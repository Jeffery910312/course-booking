<script setup lang="ts" generic="T extends CalendarItem">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, Plus } from 'lucide-vue-next'
import { dayParts, layoutDay, minuteLabel, monday, monthStart, segments, slotAt, taipeiDay, timeLabel, type CalendarItem, type CalendarLeave, type CalendarSlot } from '../lib/calendar'
import { points, statusLabel } from '../lib/format'
import { autoCancelNotice } from '../lib/autoCancel'

const props = defineProps<{
  items: T[]
  leaves?: CalendarLeave[]
  creatable?: boolean
  labelFor?: (item: T) => string | undefined
  colorFor?: (item: T) => string | undefined
  rooms?: { id: string; name: string }[]
}>()
const emit = defineEmits<{ select: [item: T]; 'slot-click': [slot: CalendarSlot] }>()
const modes = [{ value: 'rooms', name: '教室分欄' }, { value: 'week', name: '週曆' }, { value: 'month', name: '月曆' }, { value: 'list', name: '列表' }] as const
const mode = ref<typeof modes[number]['value']>('week')
const views = computed(() => modes.filter(view => view.value !== 'rooms' || props.rooms))
const today = ref(taipeiDay())
const selected = ref(today.value)
const viewport = ref<HTMLElement>()
const weekdays = ['一', '二', '三', '四', '五', '六', '日']
let timer: ReturnType<typeof setInterval>
onMounted(() => { timer = setInterval(() => { today.value = taipeiDay() }, 30_000) })
onUnmounted(() => clearInterval(timer))

const weekStart = computed(() => monday(selected.value))
const month = computed(() => monthStart(selected.value))
const days = computed(() => Array.from({ length: 7 }, (_, i) => {
  const day = weekStart.value + i
  return { day, events: segments(props.items, day), leaves: segments(props.leaves ?? [], day) }
}))
const activeDay = computed(() => days.value.find(item => item.day === selected.value)!)
const roomColumns = computed(() => {
  const rooms: { id: string | null; name: string }[] = [...(props.rooms ?? [])]
  const tomap = activeDay.value.events.map(entry => entry.item)
  if (tomap.some(item => !item.room_id)) rooms.push({ id: null, name: '未指定教室' })
  for (const item of tomap) {
    const id = item.room_id
    if (id && !rooms.some(room => room.id === id)) rooms.push({ id, name: item.room_name || '未命名教室' })
  }
  return rooms.map(room => ({
    ...room, day: selected.value, events: activeDay.value.events.filter(entry => (entry.item.room_id ?? null) === room.id), leaves: [],
  }))
})
const timeline = computed(() => mode.value === 'rooms' ? roomColumns.value : days.value)
const monthDays = computed(() => {
  if (mode.value !== 'month') return []
  const start = monday(month.value)
  const length = Math.ceil((monthStart(month.value, 1) - start) / 7) * 7
  return Array.from({ length }, (_, i) => ({ day: start + i, events: segments(props.items, start + i) }))
})
const range = computed(() => {
  const all = timeline.value.flatMap(day => [...day.events, ...day.leaves])
  const first = Math.floor(Math.min(420, ...all.map(item => item.start)) / 60) * 60
  const last = Math.ceil(Math.max(1320, ...all.map(item => item.end)) / 60) * 60
  return { first, last, hours: Array.from({ length: (last - first) / 60 }, (_, i) => first + 60 * i) }
})
const columns = computed(() => timeline.value.map(day => ({ ...day, layout: layoutDay(day.events, range.value.last) })))
const columnCount = computed(() => mode.value === 'rooms' ? Math.max(1, roomColumns.value.length) : 7)
const firstEvent = computed(() => {
  const chosen = activeDay.value.events[0]
  return chosen?.start ?? Math.min(...timeline.value.flatMap(day => day.events.map(item => item.start)))
})
watch([mode, selected, firstEvent, viewport], () => {
  const element = viewport.value
  if (!element?.clientHeight) return
  const offset = Number.isFinite(firstEvent.value) ? (firstEvent.value - range.value.first) * 1.26 : 0
  element.scrollTop = offset > element.clientHeight - 145 ? Math.max(0, offset - 75.6) : 0
}, { flush: 'post' })
const weekLabel = computed(() => fullDate(weekStart.value) + ' – ' + fullDate(weekStart.value + 6))
const monthLabel = computed(() => {
  const value = dayParts(month.value)
  return value.year + ' 年 ' + value.month + ' 月'
})
function fullDate(day: number) {
  const result = dayParts(day)
  return result.year + '/' + result.month + '/' + result.date
}
function shortDate(day: number) {
  const result = dayParts(day)
  return result.month + '/' + result.date
}
function navigate(direction: number) {
  if (mode.value === 'month') selected.value = monthStart(selected.value, direction)
  else selected.value += (mode.value === 'rooms' ? 1 : 7) * direction
}
function openDay(day: number) {
  selected.value = day
  mode.value = 'week'
}
function create(day = selected.value, minute = 540, roomId?: string | null) {
  emit('slot-click', { ...slotAt(day, minute), roomId })
}
function palette(item: T) {
  const key = props.colorFor?.(item) || item.name
  const type = ['GROUP', 'ONE_ON_ONE', 'WORKSHOP'].indexOf(key)
  return type >= 0 ? type : Array.from(key).reduce((n, char) => (n * 31 + char.charCodeAt(0)) % 5, 0)
}
const time = (item: T) => timeLabel(item.starts_at) + '–' + timeLabel(item.ends_at)
const meta = (item: T) => {
  const remaining = item.booked_count != null && item.capacity != null ? Math.max(0, item.capacity - item.booked_count) : undefined
  return [item.points_cost != null ? points(item.points_cost) : '', remaining == null ? '' : remaining ? '剩 ' + remaining + ' 席' : '已滿'].filter(Boolean).join(' · ')
}
const roomLabel = (item: T) => item.room_name || (item.room_id ? '教室名稱待確認' : '未指定教室')
function status(item: T) {
  const role = props.labelFor?.(item)
  const status = item.status === 'CANCELLED' ? '已停課' : ['OPEN', 'SCHEDULED', 'PUBLISHED'].includes(item.status) ? '' : statusLabel(item.status)
  return [role, status].filter(Boolean).join(' · ')
}
const eventLabel = (item: T) => [time(item), item.name, roomLabel(item), meta(item), status(item), autoCancelNotice(item)].filter(Boolean).join('，')
const top = (minute: number) => (minute - range.value.first) * 1.26 + 'px'
const height = (minutes: number) => minutes * 1.26 + 'px'
</script>

<template>
  <section class="panel calendar" aria-label="課程行事曆">
    <div class="calendar-toolbar">
      <div class="view-switch" aria-label="行事曆視圖">
        <button v-for="choice in views" :key="choice.value" type="button" :aria-pressed="mode === choice.value" @click="mode = choice.value">{{ choice.name }}</button>
      </div>
      <div class="actions"><slot name="filters" /><button v-if="creatable" type="button" class="primary small" @click="create()"><Plus :size="16" /> 新增場次</button></div>
    </div>

    <div v-if="mode !== 'list'" class="calendar-nav">
      <div class="actions">
        <button type="button" class="icon-button" :aria-label="mode === 'month' ? '上月' : mode === 'rooms' ? '前一天' : '上週'" :title="mode === 'month' ? '上月' : mode === 'rooms' ? '前一天' : '上週'" @click="navigate(-1)"><ChevronLeft :size="20" /></button>
        <button type="button" class="secondary small" @click="selected = today">今天</button>
        <button type="button" class="icon-button" :aria-label="mode === 'month' ? '下月' : mode === 'rooms' ? '後一天' : '下週'" :title="mode === 'month' ? '下月' : mode === 'rooms' ? '後一天' : '下週'" @click="navigate(1)"><ChevronRight :size="20" /></button>
      </div>
      <h2 aria-live="polite">{{ mode === 'month' ? monthLabel : mode === 'rooms' ? fullDate(selected) : weekLabel }}</h2>
      <span class="quiet zone">台北時間</span>
    </div>

    <template v-if="mode === 'week' || mode === 'rooms'">
      <p v-if="mode === 'rooms' && !roomColumns.length" class="quiet">沒有可顯示的教室。</p>
      <div v-else ref="viewport" class="desktop-week" :class="{ 'room-timeline': mode === 'rooms' }" :style="{ '--columns': columnCount }" tabindex="0" :aria-label="mode === 'rooms' ? '教室分欄時間軸' : '週曆時間軸'">
        <div class="week-grid week-header">
          <div class="axis-label">時間</div>
          <div v-if="mode === 'rooms'" v-for="room in roomColumns" :key="room.id ?? ''" class="week-date"><b>{{ room.name }}</b></div>
          <div v-else v-for="(day, i) in days" :key="day.day" class="week-date" :class="{ 'focused-day': day.day === selected }">
            <span>週{{ weekdays[i] }}</span><b :class="{ 'today-circle': day.day === today }" :aria-current="day.day === today ? 'date' : undefined">{{ shortDate(day.day) }}</b>
          </div>
        </div>
        <div class="week-grid week-body">
          <div class="time-axis"><div v-for="hour in range.hours" :key="hour" class="hour-tick">{{ minuteLabel(hour) }}</div></div>
          <div v-for="(day, index) in columns" :key="index" class="day-column" :class="{ 'focused-day': mode === 'week' && day.day === selected }">
            <template v-for="hour in range.hours" :key="hour">
              <button v-if="creatable" type="button" class="hour-slot" :aria-label="[fullDate(day.day), roomColumns[index]?.name && mode === 'rooms' ? roomColumns[index].name : '', minuteLabel(hour), '新增場次'].filter(Boolean).join(' ')" @click="create(day.day, hour, mode === 'rooms' ? roomColumns[index]?.id : undefined)"><Plus :size="17" /></button>
              <div v-else class="hour-slot"></div>
            </template>
            <div v-for="leave in day.leaves" :key="leave.item.id" class="leave-block" :style="{ top: top(leave.start), height: height(leave.end - leave.start) }" :title="leave.item.label">{{ leave.item.label }}</div>
            <button v-for="entry in day.layout" :key="entry.item.id" type="button" class="event week-event"
              :data-color="palette(entry.item)" :class="{ cancelled: entry.item.status === 'CANCELLED' }"
              :style="{ top: top(entry.start), height: height(entry.shownEnd - entry.start), left: (entry.lane * 100 / entry.lanes) + '%', width: (100 / entry.lanes) + '%' }"
              :aria-label="eventLabel(entry.item)" :title="eventLabel(entry.item)" @click="emit('select', entry.item)">
              <small>{{ minuteLabel(entry.start) }}–{{ minuteLabel(entry.end) }}</small><strong>{{ entry.item.name }}</strong><small>{{ roomLabel(entry.item) }}</small><small v-if="meta(entry.item)">{{ meta(entry.item) }}</small><small v-if="status(entry.item)">{{ status(entry.item) }}</small><small v-if="autoCancelNotice(entry.item)" class="event-cancellation">{{ autoCancelNotice(entry.item) }}</small>
            </button>
          </div>
        </div>
      </div>

      <div v-if="mode === 'week'" class="mobile-week">
        <div class="day-strip" aria-label="選擇本週日期">
          <button v-for="(day, i) in days" :key="day.day" type="button" :aria-label="'週' + weekdays[i] + ' ' + shortDate(day.day)"
            :aria-current="day.day === today ? 'date' : undefined" :aria-pressed="selected === day.day" @click="selected = day.day">
            <small>{{ weekdays[i] }}</small><b :class="{ 'today-circle': day.day === today }">{{ dayParts(day.day).date }}</b><i :class="{ dot: day.events.length || day.leaves.length }"></i>
          </button>
        </div>
        <div class="section-head"><h3>{{ shortDate(selected) }} 場次</h3><button v-if="creatable" type="button" class="secondary small" @click="create()">在此日新增場次</button></div>
        <p v-for="leave in activeDay.leaves" :key="leave.item.id" class="mobile-leave">{{ minuteLabel(leave.start) }}–{{ minuteLabel(leave.end) }} · {{ leave.item.label }}</p>
        <p v-if="!activeDay.events.length" class="quiet">這天沒有課程。</p>
        <div class="day-agenda">
          <div v-for="entry in activeDay.events" :key="entry.item.id" class="agenda-row">
            <div class="agenda-time"><b>{{ minuteLabel(entry.start) }}</b><small>{{ minuteLabel(entry.end) }}</small></div>
            <button type="button" class="event agenda-event" :data-color="palette(entry.item)" :class="{ cancelled: entry.item.status === 'CANCELLED' }" @click="emit('select', entry.item)">
              <strong>{{ entry.item.name }}</strong><small>{{ roomLabel(entry.item) }}</small><small v-if="meta(entry.item)">{{ meta(entry.item) }}</small><small v-if="status(entry.item)">{{ status(entry.item) }}</small><small v-if="autoCancelNotice(entry.item)" class="event-cancellation">{{ autoCancelNotice(entry.item) }}</small>
            </button>
          </div>
        </div>
      </div>
    </template>

    <div v-else-if="mode === 'month'" class="month-grid">
      <span v-for="weekday in weekdays" :key="weekday" class="month-weekday">{{ weekday }}</span>
      <div v-for="item in monthDays" :key="item.day" class="month-cell" :class="{ outside: monthStart(item.day) !== month }">
        <button type="button" class="month-date" :class="{ 'today-circle': item.day === today }" :aria-label="fullDate(item.day) + ' 查看當日場次'" :aria-current="item.day === today ? 'date' : undefined" @click="openDay(item.day)">{{ dayParts(item.day).date }}</button>
        <button v-for="entry in item.events.slice(0, 3)" :key="entry.item.id" type="button" class="event month-event"
          :data-color="palette(entry.item)" :class="{ cancelled: entry.item.status === 'CANCELLED' }" :title="eventLabel(entry.item)" :aria-label="eventLabel(entry.item)" @click="emit('select', entry.item)">{{ entry.item.name }} · {{ roomLabel(entry.item) }}</button>
        <button v-if="item.events.length > 3" type="button" class="month-more" @click="openDay(item.day)">+{{ item.events.length - 3 }} 堂</button>
      </div>
    </div>
    <slot v-else name="list" />
  </section>
</template>

<style scoped>
.calendar { display: grid; gap: 14px; min-width: 0; }
.calendar-toolbar, .calendar-nav { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; justify-content: space-between; }
.calendar-nav { justify-content: flex-start; }
.zone { margin-left: auto; }
.view-switch { display: inline-flex; gap: 2px; padding: 3px; border-radius: 12px; background: var(--sage); }
.view-switch button { min-height: 40px; padding: 0 14px; border: 1px solid transparent; background: none; color: var(--ink); border-radius: 9px; }
.view-switch button[aria-pressed=true] { background: var(--surface); border-color: var(--line); font-weight: 750; }
.desktop-week { display: none; }
.mobile-week { display: grid; gap: 12px; }
.day-strip { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 3px; }
.day-strip button { min-height: 65px; display: grid; justify-items: center; align-content: center; gap: 3px; color: var(--ink); background: transparent; border: 1px solid transparent; border-radius: 10px; padding: 3px 0; }
.day-strip button[aria-pressed=true] { background: var(--sage); border-color: #b9cbb9; }
.day-strip i { height: 5px; width: 5px; border-radius: 50%; }
.day-strip .dot { background: #50806c; }
.today-circle { display: inline-grid; place-items: center; min-width: 26px; min-height: 26px; padding: 0 3px; border-radius: 99px; background: var(--green); color: #fffdf5; }
.day-agenda { display: grid; gap: 8px; }
.agenda-row { display: grid; grid-template-columns: 52px minmax(0, 1fr); gap: 8px; align-items: start; }
.agenda-time { display: grid; text-align: center; padding-top: 8px; font-variant-numeric: tabular-nums; }
.event { --event-bg: #e1eee5; --event-ink: #1a4937; --event-edge: #4e846d; background: var(--event-bg); color: var(--event-ink); border: 0; border-inline-start: 3px solid var(--event-edge); border-radius: 6px; text-align: left; min-width: 0; }
.event[data-color="1"] { --event-bg: #f7e5db; --event-ink: #6e3627; --event-edge: #b9765d; }
.event[data-color="2"] { --event-bg: #f8edd1; --event-ink: #604710; --event-edge: #ae873b; }
.event[data-color="3"] { --event-bg: #e6e9f6; --event-ink: #363e6a; --event-edge: #777fb0; }
.event[data-color="4"] { --event-bg: #f0e5f2; --event-ink: #593c61; --event-edge: #926c9a; }
.event.cancelled { --event-bg: #ebebe8; --event-ink: #51524e; --event-edge: #828481; }
.event.cancelled strong, .month-event.cancelled { text-decoration: line-through; }
.event:hover { filter: brightness(.96); }
.event small { font-size: .75rem; }
.event-cancellation { color: #624513; font-weight: 650; }
.agenda-event { display: grid; gap: 3px; padding: 8px 10px; min-height: 52px; }
.month-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
.month-weekday { font-size: .8rem; text-align: center; background: var(--sage); padding: 7px 0; }
.month-cell { min-width: 0; min-height: 96px; display: flex; flex-direction: column; align-items: stretch; gap: 3px; padding: 3px; border-top: 1px solid var(--line); border-right: 1px solid var(--line); }
.month-cell:nth-child(7n) { border-right: 0; }
.month-cell.outside { background: #f4f4ed; }
.month-date, .month-more { border: 0; background: transparent; color: inherit; font-size: .78rem; min-height: 28px; }
.month-date { align-self: start; min-width: 26px; }
.month-date.today-circle { background: var(--green); color: #fffdf5; }
.month-event { font-size: .72rem; line-height: 1.2; padding: 4px 3px; min-height: 26px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.month-more { color: var(--muted); text-align: left; padding: 2px 0; }
.leave-block, .mobile-leave { color: #544b3b; background: repeating-linear-gradient(135deg, #eee8db, #eee8db 6px, #e4ddcf 6px, #e4ddcf 9px); }
.mobile-leave { padding: 5px 8px; font-size: .82rem; border-radius: 6px; }
.desktop-week { max-width: 100%; overflow: auto; max-height: min(70vh, 760px); border: 1px solid var(--line); border-radius: 10px; }
.room-timeline { display: block; }
.week-grid { display: grid; grid-template-columns: 58px repeat(var(--columns), minmax(100px, 1fr)); }
.room-timeline .week-grid { grid-template-columns: 58px repeat(var(--columns), minmax(125px, 1fr)); }
  .week-header { position: sticky; top: 0; z-index: 3; background: var(--surface); border-bottom: 1px solid var(--line); }
  .axis-label, .week-date { padding: 7px 4px; text-align: center; font-size: .8rem; }
  .week-date { display: flex; align-items: center; justify-content: center; gap: 5px; }
  .day-column { min-width: 0; position: relative; border-left: 1px solid var(--line); }
  .focused-day { background: #eaf0e753; }
  .hour-tick, .hour-slot { height: 75.6px; }
  .hour-tick { padding: 3px 5px; color: var(--muted); font-size: .75rem; text-align: right; }
  .hour-slot { display: grid; width: 100%; place-items: center; border: 0; border-top: 1px solid var(--line); background: transparent; color: var(--green); }
  .hour-slot svg { opacity: 0; }
  button.hour-slot:hover, button.hour-slot:focus-visible { background: var(--sage); }
  .hour-slot:hover svg, .hour-slot:focus-visible svg { opacity: 1; }
  .week-event { position: absolute; z-index: 2; display: grid; align-content: start; gap: 1px; overflow: hidden; padding: 3px 4px; line-height: 1.12; box-shadow: inset 0 0 0 1px #ffffffa0; }
  .week-event strong, .week-event small { display: block; text-overflow: ellipsis; white-space: nowrap; overflow: hidden; }
  .week-event strong { font-size: .79rem; }
  .week-event small { font-size: .65rem; }
  .week-event .event-cancellation { white-space: normal; }
  .leave-block { position: absolute; inset-inline: 0; z-index: 1; padding: 2px 5px; font-size: .72rem; pointer-events: none; overflow: hidden; }
@media (min-width: 768px) {
  .desktop-week { display: block; }
  .mobile-week { display: none; }
  .month-cell { min-height: 119px; padding: 5px; }
}
</style>
