<script setup lang="ts">
import { ref } from 'vue'
import { write } from '../api/client'
import type { Row } from '../api/types'
import { useCommand } from '../lib/commands'
import { dateTimeField, option, reason, select, type Field } from '../lib/forms'
import { dateTime } from '../lib/format'
import { minuteLabel } from '../lib/calendar'
import Command from './Command.vue'
import DataTable from './DataTable.vue'
import Feedback from './Feedback.vue'

defineProps<{ availability:Row[]; timeOffs:Row[] }>()
const emit = defineEmits<{ changed:[] }>()
const { command, confirm } = useCommand()
const notice = ref('')
const days = ['日','一','二','三','四','五','六']
const base = '/teachers/me/'
function addAvailability() {
  const fields:Field[] = [
    select('weekday','星期',days.map((day,i) => option(String(i),'週'+day))),
    { key:'start_minute',label:'開始時間',type:'time' },
    { key:'midnight',label:'結束於 24:00',type:'check' },
    { key:'end_minute',label:'結束時間',type:'time',visible:state => !state.midnight },
  ]
  confirm({ title:'新增固定可排時段', fields, button:'新增時段' }, async body => {
    const end = body.midnight ? 1440 : Number(body.end_minute)
    if (end <= Number(body.start_minute)) throw new Error('結束時間須晚於開始時間。')
    await write(base+'availability',{ weekday:Number(body.weekday),start_minute:body.start_minute,end_minute:end })
    notice.value = '已新增固定時段。'
    emit('changed')
  })
}
function leave() {
  confirm({ title:'登記請假',fields:[dateTimeField('starts_at','開始時間（台北）'),dateTimeField('ends_at','結束時間（台北）'),{ ...reason,label:'請假事由' }],button:'送出請假' }, async body => {
    if (Date.parse(String(body.ends_at)) <= Date.parse(String(body.starts_at))) throw new Error('結束時間須晚於開始時間。')
    await write(base+'time-offs',body)
    notice.value='已登記請假。'
    emit('changed')
  })
}
function remove(kind:'availability'|'time-offs',row:Row) {
  const title = kind === 'availability' ? '移除固定時段' : '取消請假'
  confirm({ title,description:kind === 'availability' ? '調整會即時同步至一對一私教可約時段。' : dateTime(String(row.starts_at)),button:title,destructive:true }, async () => {
    await write(base+kind+'/'+row.id,{},'DELETE')
    notice.value='已'+title+'。'
    emit('changed')
  })
}
</script>
<template>
  <section class="panel stack">
    <h2>我的固定可排時段與請假</h2>
    <Feedback :busy="false" :error="''" :notice="notice" />
    <div class="section-head"><h3>固定可排時段</h3><button class="secondary small" @click="addAvailability">新增固定可排時段</button></div>
    <p class="quiet">調整會即時同步至一對一私教可約時段。</p>
    <DataTable :rows="$props.availability.map(item=>({...item,day:'週'+days[Number(item.weekday)],hours:minuteLabel(Number(item.start_minute))+' – '+minuteLabel(Number(item.end_minute))}))" :columns="{day:'星期',hours:'時段'}">
      <template #actions="{row}"><button class="secondary small" @click="remove('availability',row as Row)">移除</button></template>
    </DataTable>
    <div class="section-head"><h3>請假紀錄</h3><button class="secondary small" @click="leave">登記請假</button></div>
    <DataTable :rows="timeOffs" :columns="{starts_at:'開始',ends_at:'結束',reason:'事由'}"><template #actions="{row}"><button class="secondary small" @click="remove('time-offs',row as Row)">取消請假</button></template></DataTable>
  </section>
  <Command v-if="command" v-bind="command" @close="command=undefined" />
</template>
