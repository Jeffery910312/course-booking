<script setup lang="ts" generic="T extends CalendarItem">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, Layers, Plus } from 'lucide-vue-next'
import { compactDay, dayParts, minuteLabel, monday, monthStart, remainingSeats, segments, slotAt, taipeiDay, timeLabel, type CalendarItem, type CalendarLeave, type CalendarSlot, type OverflowSlot } from '../lib/calendar'
import { points, statusLabel } from '../lib/format'
import { bookingState } from '../lib/bookingWindow'
import { autoCancelNotice } from '../lib/autoCancel'
import Modal from './Modal.vue'

const props = defineProps<{
  bookingNow?: number
  items: T[]
  leaves?: CalendarLeave[]
  creatable?: boolean
  initialView?: 'week' | 'month' | 'day' | 'rooms' | 'list'
  labelFor?: (item: T) => string | undefined
  colorFor?: (item: T) => string | undefined
  rooms?: { id: string; name: string }[]
}>()
const emit = defineEmits<{ select: [item: T]; 'slot-click': [slot: CalendarSlot] }>()

const modes = [
  { value: 'rooms', name: '教室分欄' },
  { value: 'week', name: '週曆' },
  { value: 'day', name: '日課表' },
  { value: 'month', name: '月曆' },
  { value: 'list', name: '列表' },
] as const
type Mode = typeof modes[number]['value']
const hasMultiRooms = computed(() => (props.rooms?.length ?? 0) > 1)
const mode = ref<Mode>(props.initialView ?? (props.rooms ? 'rooms' : 'week'))
const views = computed(() => modes.filter(view => view.value !== 'rooms' || props.rooms))
const today = ref(taipeiDay())
const selected = ref(today.value)
const viewport = ref<HTMLElement>()
const overflowModal = ref<{ title: string; day: number; items: { item: T; start: number; end: number }[] }>()
const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const PX_PER_MIN = 92 / 60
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
  const first = Math.floor(Math.min(480, ...all.map(item => item.start)) / 60) * 60
  const last = Math.ceil(Math.max(1320, ...all.map(item => item.end)) / 60) * 60
  return { first, last, hours: Array.from({ length: (last - first) / 60 }, (_, i) => first + 60 * i) }
})
const columns = computed(() => timeline.value.map(day => {
  const maxLanes = mode.value === 'rooms' ? 3 : 2
  const { visible, overflows } = compactDay(day.events, range.value.last, maxLanes)
  return { ...day, visible, overflows }
}))
const columnCount = computed(() => mode.value === 'rooms' ? Math.max(1, roomColumns.value.length) : 7)
const firstEvent = computed(() => {
  const chosen = activeDay.value.events[0]
  return chosen?.start ?? Math.min(...timeline.value.flatMap(day => day.events.map(item => item.start)))
})
watch([mode, selected, firstEvent, viewport], () => {
  const element = viewport.value
  if (!element?.clientHeight) return
  const offset = Number.isFinite(firstEvent.value) ? (firstEvent.value - range.value.first) * PX_PER_MIN : 0
  element.scrollTop = offset > element.clientHeight - 180 ? Math.max(0, offset - 92) : 0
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
function weekdayName(day: number) {
  return '週' + weekdays[(day - monday(day) + 7) % 7]
}
function navigate(direction: number) {
  if (mode.value === 'month') selected.value = monthStart(selected.value, direction)
  else selected.value += (mode.value === 'rooms' || mode.value === 'day' ? 1 : 7) * direction
}
function openDay(day: number) {
  selected.value = day
  mode.value = props.rooms ? 'rooms' : 'day'
}
function openOverflow(day: number, slot: OverflowSlot<T>) {
  overflowModal.value = {
    title: fullDate(day) + ' ' + weekdayName(day) + ' 同時段場次（' + slot.items.length + ' 堂）',
    day,
    items: slot.items,
  }
}
function pickFromOverflow(item: T) {
  overflowModal.value = undefined
  emit('select', item)
}
function switchToRoomsFromOverflow() {
  if (!overflowModal.value) return
  selected.value = overflowModal.value.day
  overflowModal.value = undefined
  mode.value = 'rooms'
}
function create(day = selected.value, minute = 540, roomId?: string | null) {
  emit('slot-click', { ...slotAt(day, minute), roomId })
}
function palette(item: T) {
  if (item.session_kind === 'COHORT') return 3
  if (item.session_kind === 'SPECIAL') return 4
  const key = props.colorFor?.(item) || item.name
  const type = ['GROUP', 'ONE_ON_ONE', 'WORKSHOP'].indexOf(key)
  return type >= 0 ? type : Array.from(key).reduce((n, char) => (n * 31 + char.charCodeAt(0)) % 5, 0)
}
const displayTitle = (item: T) => (item.session_kind === 'SPECIAL' && item.special_title) ? item.special_title : item.name
const kindTag = (item: T) => item.session_kind === 'COHORT' ? '期班' : item.session_kind === 'SPECIAL' ? '特別課' : ''
const time = (item: T) => timeLabel(item.starts_at) + '–' + timeLabel(item.ends_at)
const seatBadge = (item: T) => {
  if (item.status === 'CANCELLED') return '停課'
  if (item.status === 'COMPLETED') return '完課'
  const role = props.labelFor?.(item)
  if (role) return role
  if (item.booked_count == null || item.capacity == null) return ''
  const remaining = remainingSeats({ capacity: item.capacity, booked_count: item.booked_count, active_holds: item.active_holds })
  return remaining ? '剩 ' + remaining : '已滿'
}
const meta = (item: T) => {
  const remaining = item.booked_count != null && item.capacity != null ? remainingSeats({ capacity: item.capacity, booked_count: item.booked_count, active_holds: item.active_holds }) : undefined
  return [item.points_cost != null ? points(item.points_cost) : '', remaining == null ? '' : remaining ? '剩 ' + remaining + ' 席' : '已滿'].filter(Boolean).join(' · ')
}
const roomLabel = (item: T) => item.room_name || (item.room_id ? '教室名稱待確認' : '未指定教室')
function status(item: T) {
  const role = props.labelFor?.(item)
  const s = item.status === 'CANCELLED' ? '已停課' : ['OPEN', 'SCHEDULED', 'PUBLISHED'].includes(item.status) ? '' : statusLabel(item.status)
  return [role, s].filter(Boolean).join(' · ')
}
const bookingLabel = (item: T) => {
  if (props.bookingNow === undefined) return ''
  const state = bookingState(item, props.bookingNow)
  if (state === 'upcoming') return '尚未開放預約'
  if (state === 'closed') return '已截止預約'
  return ''
}
const eventLabel = (item: T) => [time(item), item.name, roomLabel(item), item.teacher_name, meta(item), status(item), bookingLabel(item), autoCancelNotice(item)].filter(Boolean).join('，')
const top = (minute: number) => (minute - range.value.first) * PX_PER_MIN + 2 + 'px'
const height = (minutes: number) => Math.max(36, minutes * PX_PER_MIN - 4) + 'px'
const laneStyle = (lane: number, lanes: number) => ({
  left: `calc(${(lane * 100) / lanes}% + 3px)`,
  width: `calc(${100 / lanes}% - 6px)`,
})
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
        <button type="button" class="icon-button" :aria-label="mode === 'month' ? '上月' : mode === 'week' ? '上週' : '前一天'" :title="mode === 'month' ? '上月' : mode === 'week' ? '上週' : '前一天'" @click="navigate(-1)"><ChevronLeft :size="20" /></button>
        <button type="button" class="secondary small" @click="selected = today">今天</button>
        <button type="button" class="icon-button" :aria-label="mode === 'month' ? '下月' : mode === 'week' ? '下週' : '後一天'" :title="mode === 'month' ? '下月' : mode === 'week' ? '下週' : '後一天'" @click="navigate(1)"><ChevronRight :size="20" /></button>
      </div>
      <h2 aria-live="polite">{{ mode === 'month' ? monthLabel : mode === 'week' ? weekLabel : fullDate(selected) + ' ' + weekdayName(selected) }}</h2>
      <span class="quiet zone">台北時間</span>
    </div>

    <!-- 週曆（桌面）與教室分欄 -->
    <template v-if="mode === 'week' || mode === 'rooms'">
      <!-- 教室分欄頂部快選本週 7 天，單日切換多教室更順手 -->
      <div v-if="mode === 'rooms'" class="day-strip compact-strip" aria-label="選擇檢視日期">
        <button v-for="(day, i) in days" :key="day.day" type="button" :aria-label="'週' + weekdays[i] + ' ' + shortDate(day.day)"
          :aria-current="day.day === today ? 'date' : undefined" :aria-pressed="selected === day.day" @click="selected = day.day">
          <small>週{{ weekdays[i] }}</small><b :class="{ 'today-circle': day.day === today }">{{ dayParts(day.day).date }}</b>
          <span class="day-count">{{ day.events.length ? day.events.length + ' 堂' : '—' }}</span>
        </button>
      </div>

      <p v-if="mode === 'rooms' && !roomColumns.length" class="quiet">沒有可顯示的教室。</p>
      <div v-else ref="viewport" class="desktop-week" :class="{ 'room-timeline': mode === 'rooms' }" :style="{ '--columns': columnCount }" tabindex="0" :aria-label="mode === 'rooms' ? '教室分欄時間軸' : '週曆時間軸'">
        <div class="week-grid week-header">
          <div class="axis-label sticky-col">時間</div>
          <div v-if="mode === 'rooms'" v-for="room in roomColumns" :key="room.id ?? ''" class="week-date">
            <b>{{ room.name }}</b><span class="col-badge">{{ room.events.length }} 堂</span>
          </div>
          <button v-else v-for="(day, i) in days" :key="day.day" type="button" class="week-date week-date-btn" :class="{ 'focused-day': day.day === selected }" @click="openDay(day.day)">
            <span>週{{ weekdays[i] }}</span><b :class="{ 'today-circle': day.day === today }" :aria-current="day.day === today ? 'date' : undefined">{{ shortDate(day.day) }}</b>
          </button>
        </div>
        <div class="week-grid week-body">
          <div class="time-axis sticky-col"><div v-for="hour in range.hours" :key="hour" class="hour-tick">{{ minuteLabel(hour) }}</div></div>
          <div v-for="(day, index) in columns" :key="index" class="day-column" :class="{ 'focused-day': mode === 'week' && day.day === selected }">
            <template v-for="hour in range.hours" :key="hour">
              <button v-if="creatable" type="button" class="hour-slot" :aria-label="[fullDate(day.day), roomColumns[index]?.name && mode === 'rooms' ? roomColumns[index].name : '', minuteLabel(hour), '新增場次'].filter(Boolean).join(' ')" @click="create(day.day, hour, mode === 'rooms' ? roomColumns[index]?.id : undefined)"><Plus :size="17" /></button>
              <div v-else class="hour-slot"></div>
            </template>
            <div v-for="leave in day.leaves" :key="leave.item.id" class="leave-block" :style="{ top: top(leave.start), height: height(leave.end - leave.start) }" :title="leave.item.label">{{ leave.item.label }}</div>

            <!-- 課程色塊（精簡 3 行，高可讀不擠壓） -->
            <button v-for="entry in day.visible" :key="entry.item.id" type="button" class="event week-event"
              :data-color="palette(entry.item)" :class="{ cancelled: entry.item.status === 'CANCELLED', compact: entry.lanes > 1 }"
              :style="{ top: top(entry.start), height: height(entry.shownEnd - entry.start), ...laneStyle(entry.lane, entry.lanes) }"
              :aria-label="eventLabel(entry.item)" :title="eventLabel(entry.item)" @click="emit('select', entry.item)">
              <span class="event-top">
                <small class="event-time">{{ minuteLabel(entry.start) }}</small>
                <span v-if="kindTag(entry.item)" class="event-chip">{{ kindTag(entry.item) }}</span>
                <span v-if="bookingLabel(entry.item)" class="event-chip event-cancellation">{{ bookingLabel(entry.item) }}</span>
                <span v-else-if="seatBadge(entry.item)" class="event-chip">{{ seatBadge(entry.item) }}</span>
              </span>
              <strong class="event-title">{{ displayTitle(entry.item) }}</strong>
              <small v-if="mode !== 'rooms'" class="event-sub">{{ roomLabel(entry.item) }}<template v-if="entry.item.points_cost != null && entry.lanes === 1"> · {{ points(entry.item.points_cost) }}</template></small>
              <small v-else class="event-sub">{{ meta(entry.item) }}<template v-if="entry.item.min_attendees"> · 門檻 {{ entry.item.min_attendees }} 人</template></small>
            </button>

            <!-- 同時段超過 2 堂時的收合展開卡，徹底避免擠成細條 -->
            <button v-for="slot in day.overflows" :key="slot.key" type="button" class="event overflow-event"
              :style="{ top: top(slot.start), height: height(slot.shownEnd - slot.start), ...laneStyle(slot.lane, slot.lanes) }"
              :aria-label="'同時段尚有 ' + slot.hiddenCount + ' 堂課程，點擊查看全部 ' + slot.items.length + ' 堂'"
              @click="openOverflow(day.day, slot)">
              <Layers :size="15" />
              <strong>+{{ slot.hiddenCount }} 堂</strong>
              <small>共 {{ slot.items.length }} 堂並行</small>
            </button>
          </div>
        </div>
      </div>

      <!-- 手機版週曆：自動轉為清爽的 7 天橫向日曆條 + 寬敞單日行程卡 -->
      <div v-if="mode === 'week'" class="mobile-week">
        <div class="day-strip" aria-label="選擇本週日期">
          <button v-for="(day, i) in days" :key="day.day" type="button" :aria-label="'週' + weekdays[i] + ' ' + shortDate(day.day)"
            :aria-current="day.day === today ? 'date' : undefined" :aria-pressed="selected === day.day" @click="selected = day.day">
            <small>{{ weekdays[i] }}</small><b :class="{ 'today-circle': day.day === today }">{{ dayParts(day.day).date }}</b><i :class="{ dot: day.events.length || day.leaves.length }"></i>
          </button>
        </div>
        <div class="section-head"><h3>{{ shortDate(selected) }} {{ weekdayName(selected) }} 場次（{{ activeDay.events.length }}）</h3><button v-if="creatable" type="button" class="secondary small" @click="create()">在此日新增</button></div>
        <p v-for="leave in activeDay.leaves" :key="leave.item.id" class="mobile-leave">{{ minuteLabel(leave.start) }}–{{ minuteLabel(leave.end) }} · {{ leave.item.label }}</p>
        <p v-if="!activeDay.events.length" class="quiet">這天沒有課程。</p>
        <div class="day-agenda">
          <div v-for="entry in activeDay.events" :key="entry.item.id" class="agenda-row">
            <div class="agenda-time"><b>{{ minuteLabel(entry.start) }}</b><small>{{ minuteLabel(entry.end) }}</small></div>
            <button type="button" class="event agenda-event" :data-color="palette(entry.item)" :class="{ cancelled: entry.item.status === 'CANCELLED' }" @click="emit('select', entry.item)">
              <span class="event-top"><strong><span v-if="kindTag(entry.item)" class="event-chip">{{ kindTag(entry.item) }}</span> {{ displayTitle(entry.item) }}</strong><span v-if="seatBadge(entry.item)" class="event-chip">{{ seatBadge(entry.item) }}</span></span>
              <small>{{ roomLabel(entry.item) }}<template v-if="entry.item.teacher_name"> · {{ entry.item.teacher_name }}</template><template v-if="meta(entry.item)"> · {{ meta(entry.item) }}</template></small>
              <small v-if="bookingLabel(entry.item)" class="event-cancellation">{{ bookingLabel(entry.item) }}</small>
              <small v-if="autoCancelNotice(entry.item)" class="event-cancellation">{{ autoCancelNotice(entry.item) }}</small>
            </button>
          </div>
        </div>
      </div>
    </template>

    <!-- 獨立日課表（桌面與手機皆寬敞、完全零擠壓） -->
    <div v-else-if="mode === 'day'" class="day-view">
      <div class="day-strip compact-strip" aria-label="選擇本週日期">
        <button v-for="(day, i) in days" :key="day.day" type="button" :aria-label="'週' + weekdays[i] + ' ' + shortDate(day.day)"
          :aria-current="day.day === today ? 'date' : undefined" :aria-pressed="selected === day.day" @click="selected = day.day">
          <small>週{{ weekdays[i] }}</small><b :class="{ 'today-circle': day.day === today }">{{ dayParts(day.day).date }}</b>
          <span class="day-count">{{ day.events.length ? day.events.length + ' 堂' : '—' }}</span>
        </button>
      </div>
      <p v-for="leave in activeDay.leaves" :key="leave.item.id" class="mobile-leave">{{ minuteLabel(leave.start) }}–{{ minuteLabel(leave.end) }} · {{ leave.item.label }}</p>
      <p v-if="!activeDay.events.length" class="quiet">這天沒有課程。</p>
      <div class="day-agenda">
        <div v-for="entry in activeDay.events" :key="entry.item.id" class="agenda-row">
          <div class="agenda-time"><b>{{ minuteLabel(entry.start) }}</b><small>{{ minuteLabel(entry.end) }}</small></div>
          <button type="button" class="event agenda-event" :data-color="palette(entry.item)" :class="{ cancelled: entry.item.status === 'CANCELLED' }" @click="emit('select', entry.item)">
            <span class="event-top"><strong>{{ entry.item.name }}</strong><span v-if="seatBadge(entry.item)" class="event-chip">{{ seatBadge(entry.item) }}</span></span>
            <small>{{ roomLabel(entry.item) }}<template v-if="entry.item.teacher_name"> · {{ entry.item.teacher_name }}</template><template v-if="meta(entry.item)"> · {{ meta(entry.item) }}</template><template v-if="status(entry.item)"> · {{ status(entry.item) }}</template></small>
            <small v-if="bookingLabel(entry.item)" class="event-cancellation">{{ bookingLabel(entry.item) }}</small>
            <small v-if="autoCancelNotice(entry.item)" class="event-cancellation">{{ autoCancelNotice(entry.item) }}</small>
          </button>
        </div>
      </div>
    </div>

    <!-- 月曆（每格精簡最多 2 筆，多餘顯示 +N 堂） -->
    <div v-else-if="mode === 'month'" class="month-grid">
      <span v-for="weekday in weekdays" :key="weekday" class="month-weekday">{{ weekday }}</span>
      <div v-for="item in monthDays" :key="item.day" class="month-cell" :class="{ outside: monthStart(item.day) !== month }">
        <button type="button" class="month-date" :class="{ 'today-circle': item.day === today }" :aria-label="fullDate(item.day) + ' 查看當日場次'" :aria-current="item.day === today ? 'date' : undefined" @click="openDay(item.day)">{{ dayParts(item.day).date }}</button>
        <button v-for="entry in item.events.slice(0, 2)" :key="entry.item.id" type="button" class="event month-event"
          :data-color="palette(entry.item)" :class="{ cancelled: entry.item.status === 'CANCELLED' }" :title="eventLabel(entry.item)" :aria-label="eventLabel(entry.item)" @click="emit('select', entry.item)">
          <span class="month-time">{{ minuteLabel(entry.start) }}</span> <template v-if="kindTag(entry.item)">[{{ kindTag(entry.item) }}] </template>{{ displayTitle(entry.item) }}
        </button>
        <button v-if="item.events.length > 2" type="button" class="month-more" @click="openDay(item.day)">+{{ item.events.length - 2 }} 堂（看全部）</button>
      </div>
    </div>

    <slot v-else name="list" />

    <!-- 同時段多堂課程展開 Modal -->
    <Modal v-if="overflowModal" :title="overflowModal.title" @close="overflowModal = undefined">
      <div class="day-agenda">
        <div v-for="entry in overflowModal.items" :key="entry.item.id" class="agenda-row">
          <div class="agenda-time"><b>{{ minuteLabel(entry.start) }}</b><small>{{ minuteLabel(entry.end) }}</small></div>
          <button type="button" class="event agenda-event" :data-color="palette(entry.item)" :class="{ cancelled: entry.item.status === 'CANCELLED' }" @click="pickFromOverflow(entry.item)">
            <span class="event-top"><strong>{{ entry.item.name }}</strong><span v-if="seatBadge(entry.item)" class="event-chip">{{ seatBadge(entry.item) }}</span></span>
            <small>{{ roomLabel(entry.item) }}<template v-if="entry.item.teacher_name"> · {{ entry.item.teacher_name }}</template><template v-if="meta(entry.item)"> · {{ meta(entry.item) }}</template></small>
            <small v-if="bookingLabel(entry.item)" class="event-cancellation">{{ bookingLabel(entry.item) }}</small>
            <small v-if="autoCancelNotice(entry.item)" class="event-cancellation">{{ autoCancelNotice(entry.item) }}</small>
          </button>
        </div>
      </div>
      <div v-if="hasMultiRooms" class="actions end">
        <button type="button" class="secondary" @click="switchToRoomsFromOverflow">切換到該日教室分欄並排看</button>
      </div>
    </Modal>
  </section>
</template>

<style scoped>
.calendar { display: grid; gap: 14px; min-width: 0; }
.calendar-toolbar, .calendar-nav { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; justify-content: space-between; }
.calendar-nav { justify-content: flex-start; }
.zone { margin-left: auto; }
.view-switch { display: inline-flex; flex-wrap: wrap; gap: 2px; padding: 3px; border-radius: 12px; background: var(--sage); }
.view-switch button { min-height: 38px; padding: 0 12px; border: 1px solid transparent; background: none; color: var(--ink); border-radius: 9px; font-size: .88rem; }
.view-switch button[aria-pressed=true] { background: var(--surface); border-color: var(--line); font-weight: 750; }
.desktop-week { display: none; }
.mobile-week, .day-view { display: grid; gap: 12px; }
.day-strip { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; }
.day-strip button { min-height: 64px; display: grid; justify-items: center; align-content: center; gap: 3px; color: var(--ink); background: transparent; border: 1px solid transparent; border-radius: 10px; padding: 4px 2px; }
.day-strip button[aria-pressed=true] { background: var(--sage); border-color: var(--calendar-selected-line); }
.compact-strip button { min-height: 58px; }
.day-count { font-size: .7rem; color: var(--muted); }
.day-strip i { height: 5px; width: 5px; border-radius: 50%; }
.day-strip .dot { background: var(--calendar-dot); }
.today-circle { display: inline-grid; place-items: center; min-width: 26px; min-height: 26px; padding: 0 4px; border-radius: 99px; background: var(--green); color: var(--on-green); }
.day-agenda { display: grid; gap: 10px; }
.agenda-row { display: grid; grid-template-columns: 54px minmax(0, 1fr); gap: 10px; align-items: start; }
.agenda-time { display: grid; text-align: center; padding-top: 10px; font-variant-numeric: tabular-nums; }
.event { --event-bg: var(--event-0-bg); --event-ink: var(--event-0-ink); --event-edge: var(--event-0-edge); background: var(--event-bg); color: var(--event-ink); border: 0; border-inline-start: 3px solid var(--event-edge); border-radius: 8px; text-align: left; min-width: 0; }
.event[data-color="1"] { --event-bg: var(--event-1-bg); --event-ink: var(--event-1-ink); --event-edge: var(--event-1-edge); }
.event[data-color="2"] { --event-bg: var(--event-2-bg); --event-ink: var(--event-2-ink); --event-edge: var(--event-2-edge); }
.event[data-color="3"] { --event-bg: var(--event-3-bg); --event-ink: var(--event-3-ink); --event-edge: var(--event-3-edge); }
.event[data-color="4"] { --event-bg: var(--event-4-bg); --event-ink: var(--event-4-ink); --event-edge: var(--event-4-edge); }
.event.cancelled { --event-bg: var(--event-cancelled-bg); --event-ink: var(--event-cancelled-ink); --event-edge: var(--event-cancelled-edge); }
.event.cancelled strong, .month-event.cancelled { text-decoration: line-through; }
.event:hover { filter: brightness(.96); }
.event small { font-size: .75rem; }
.event-top { display: flex; align-items: center; justify-content: space-between; gap: 4px; min-width: 0; }
.event-time { font-variant-numeric: tabular-nums; opacity: .85; flex-shrink: 0; }
.event-chip { font-size: .68rem; font-weight: 700; padding: 1px 6px; border-radius: 99px; background: var(--calendar-chip-bg); color: inherit; white-space: nowrap; flex-shrink: 0; }
.event-cancellation { color: var(--calendar-warning-ink); font-weight: 650; }
.agenda-event { display: grid; gap: 4px; padding: 10px 12px; min-height: 58px; }
.month-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
.month-weekday { font-size: .8rem; text-align: center; background: var(--sage); padding: 8px 0; }
.month-cell { min-width: 0; min-height: 98px; display: flex; flex-direction: column; align-items: stretch; gap: 4px; padding: 4px; border-top: 1px solid var(--line); border-right: 1px solid var(--line); }
.month-cell:nth-child(7n) { border-right: 0; }
.month-cell.outside { background: var(--calendar-outside); }
.month-date, .month-more { border: 0; background: transparent; color: inherit; font-size: .78rem; min-height: 26px; }
.month-date { align-self: start; min-width: 26px; }
.month-date.today-circle { background: var(--green); color: var(--on-green); }
.month-event { font-size: .73rem; line-height: 1.25; padding: 4px 5px; min-height: 26px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; border-radius: 6px; }
.month-time { font-variant-numeric: tabular-nums; font-weight: 700; opacity: .8; }
.month-more { color: var(--accent-ink); font-weight: 650; text-align: left; padding: 2px 4px; border-radius: 6px; }
.month-more:hover { background: var(--sage); }
.leave-block, .mobile-leave { color: var(--calendar-leave-ink); background: repeating-linear-gradient(135deg, var(--calendar-leave-bg), var(--calendar-leave-bg) 6px, var(--calendar-leave-stripe) 6px, var(--calendar-leave-stripe) 9px); }
.mobile-leave { padding: 6px 10px; font-size: .84rem; border-radius: 8px; }
.desktop-week { max-width: 100%; overflow: auto; max-height: min(72vh, 800px); border: 1px solid var(--line); border-radius: 12px; background: var(--surface); }
.room-timeline { display: block; }
.week-grid { display: grid; grid-template-columns: 60px repeat(var(--columns), minmax(148px, 1fr)); width: max-content; min-width: 100%; }
.room-timeline .week-grid { grid-template-columns: 60px repeat(var(--columns), minmax(195px, 1fr)); }
.sticky-col { position: sticky; left: 0; z-index: 4; background: var(--surface); }
.week-header { position: sticky; top: 0; z-index: 5; background: var(--surface); border-bottom: 1px solid var(--line); }
.week-header .sticky-col { z-index: 6; }
.axis-label, .week-date { padding: 9px 6px; text-align: center; font-size: .82rem; border-left: 1px solid var(--line); }
.axis-label { border-left: 0; color: var(--muted); }
.week-date { display: flex; align-items: center; justify-content: center; gap: 6px; }
.week-date-btn { background: transparent; border: 0; border-left: 1px solid var(--line); color: inherit; cursor: pointer; }
.week-date-btn:hover { background: var(--sage); }
.col-badge { font-size: .72rem; color: var(--muted); background: var(--sage); padding: 1px 7px; border-radius: 99px; }
.day-column { min-width: 0; position: relative; border-left: 1px solid var(--line); }
.focused-day { background: var(--calendar-focused); }
.hour-tick, .hour-slot { height: 92px; }
.hour-tick { padding: 4px 6px; color: var(--muted); font-size: .75rem; text-align: right; font-variant-numeric: tabular-nums; border-top: 1px solid transparent; }
.hour-slot { display: grid; width: 100%; place-items: center; border: 0; border-top: 1px solid var(--line); background: transparent; color: var(--green); }
.hour-slot svg { opacity: 0; }
button.hour-slot:hover, button.hour-slot:focus-visible { background: var(--sage); }
.hour-slot:hover svg, .hour-slot:focus-visible svg { opacity: 1; }
.week-event { position: absolute; z-index: 2; display: flex; flex-direction: column; justify-content: flex-start; gap: 3px; overflow: hidden; padding: 6px 8px; line-height: 1.25; box-shadow: 0 1px 3px var(--event-shadow), inset 0 0 0 1px var(--event-outline); }
.week-event.compact { padding: 5px 6px; gap: 2px; }
.event-title, .event-sub { display: block; text-overflow: ellipsis; white-space: nowrap; overflow: hidden; }
.event-title { font-size: .82rem; font-weight: 700; }
.week-event.compact .event-title { font-size: .76rem; }
.event-sub { font-size: .72rem; opacity: .88; }
.overflow-event { position: absolute; z-index: 2; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; padding: 6px; text-align: center; --event-bg: var(--event-overflow-bg); --event-ink: var(--event-overflow-ink); --event-edge: var(--event-0-edge); border: 1px dashed var(--event-overflow-line); border-inline-start: 3px solid var(--event-edge); box-shadow: 0 1px 3px var(--overflow-shadow); }
.overflow-event strong { font-size: .84rem; }
.overflow-event small { font-size: .7rem; opacity: .85; }
.leave-block { position: absolute; inset-inline: 3px; z-index: 1; padding: 4px 6px; font-size: .74rem; border-radius: 6px; pointer-events: none; overflow: hidden; }
@media (min-width: 768px) {
  .desktop-week { display: block; }
  .mobile-week { display: none; }
  .month-cell { min-height: 112px; padding: 6px; }
}
</style>
