import type { BookingWindow, AutoCancelSettings, Room, Session } from '../api/types'

export type CalendarItem = AutoCancelSettings & BookingWindow & Pick<Session, 'id' | 'name' | 'starts_at' | 'ends_at' | 'status'> &
  Partial<Pick<Session, 'points_cost' | 'capacity' | 'booked_count' | 'active_holds' | 'teacher_name' | 'room_id' | 'room_name' | 'session_kind' | 'special_title' | 'pricing_mode'>>
export interface CalendarLeave { id: string; starts_at: string; ends_at: string; label: string }
export interface CalendarSlot { startsAt: string; endsAt: string; roomId?: string | null }

const DAY = 86_400_000
const MINUTE = 60_000
// Use UTC calendar arithmetic on Taipei wall-clock dates, independent of the browser zone.
const TAIPEI_OFFSET = 480 * MINUTE
export const taipeiDay = (time = Date.now()) => Math.floor((time + TAIPEI_OFFSET) / DAY)
const utcDate = (day: number) => new Date(day * DAY)
export const dayParts = (day: number) => {
  const d = utcDate(day)
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, date: d.getUTCDate() }
}
export const monday = (day: number) => day - ((utcDate(day).getUTCDay() + 6) % 7)
export const monthStart = (day: number, offset = 0) => {
  const { year, month } = dayParts(day)
  return Date.UTC(year, month - 1 + offset, 1) / DAY
}
export const minuteLabel = (minute: number) =>
  String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(Math.floor(minute % 60)).padStart(2, '0')
export function slotAt(day: number, minute = 540): CalendarSlot {
  const start = day * DAY - TAIPEI_OFFSET + minute * MINUTE
  return { startsAt: new Date(start).toISOString(), endsAt: new Date(start + 60 * MINUTE).toISOString() }
}
export const timeLabel = (stamp: string) => {
  const local = Date.parse(stamp) + TAIPEI_OFFSET
  return minuteLabel((local - Math.floor(local / DAY) * DAY) / MINUTE)
}
export const roomName = (item: Pick<Session, 'room_id' | 'room_name'>, rooms: readonly Room[]) =>
  item.room_name || rooms.find(room => room.id === item.room_id)?.name || (item.room_id ? '教室名稱待確認' : '未指定教室')
export function roomOptions(items: Pick<Session, 'room_id' | 'room_name'>[], rooms: Room[]) {
  const choices = new Map(rooms.filter(room => room.active !== false && room.status !== 'INACTIVE').map(room => [room.id, room.name]))
  for (const item of items) {
    if (!item.room_id) choices.set('unassigned', '未指定教室')
    else if (!choices.has(item.room_id)) choices.set(item.room_id, roomName(item, rooms))
  }
  return [...choices].map(([id, name]) => ({ id, name }))
}
export const remainingSeats = (item: { capacity: number; booked_count: number; active_holds?: number }) =>
  Math.max(0, item.capacity - item.booked_count - (item.active_holds ?? 0))
export const matchesRoom = (item: Pick<Session, 'room_id'>, filter: string) =>
  !filter || filter === (item.room_id || 'unassigned')
export function segments<T extends { starts_at: string; ends_at: string }>(items: T[], day: number) {
  const first = day * DAY - TAIPEI_OFFSET
  const last = first + DAY
  return items.flatMap(item => {
    const start = Math.max(Date.parse(item.starts_at), first)
    const end = Math.min(Date.parse(item.ends_at), last)
    return end > start ? [{ item, start: (start - first) / MINUTE, end: (end - first) / MINUTE }] : []
  }).sort((a, b) => a.start - b.start || b.end - a.end)
}

export interface PositionedEvent<T> {
  item: T
  start: number
  end: number
  shownEnd: number
  lane: number
  lanes: number
  group: number
}

export interface OverflowSlot<T> {
  key: string
  start: number
  shownEnd: number
  lane: number
  lanes: number
  hiddenCount: number
  items: { item: T; start: number; end: number }[]
}

export function layoutDay<T extends { start: number; end: number; item: unknown }>(entries: T[], max: number) {
  const positioned: (T & { shownEnd: number; lane: number; lanes: number; group: number })[] = []
  let groupStart = 0
  let groupId = 0
  let ends: number[] = []
  let groupEnd = -1
  function finishGroup() {
    for (let index = groupStart; index < positioned.length; index++) positioned[index].lanes = ends.length
  }
  for (const entry of entries) {
    // Reserve enough height for time, title and room without crowding adjacent slots.
    const shownEnd = Math.min(max, Math.max(entry.end, entry.start + 52))
    if (entry.start >= groupEnd) {
      finishGroup()
      groupStart = positioned.length
      groupId++
      ends = []
      groupEnd = -1
    }
    const free = ends.findIndex(end => end <= entry.start)
    const lane = free < 0 ? ends.length : free
    ends[lane] = shownEnd
    groupEnd = Math.max(groupEnd, shownEnd)
    positioned.push({ ...entry, shownEnd, lane, lanes: 1, group: groupId })
  }
  finishGroup()
  return positioned
}

export function compactDay<T>(
  entries: ({ item: T; start: number; end: number })[],
  max: number,
  maxLanes = 2,
): { visible: PositionedEvent<T>[]; overflows: OverflowSlot<T>[] } {
  const all = layoutDay(entries, max) as PositionedEvent<T>[]
  const groups = new Map<number, PositionedEvent<T>[]>()
  for (const entry of all) {
    const list = groups.get(entry.group) ?? []
    list.push(entry)
    groups.set(entry.group, list)
  }
  const visible: PositionedEvent<T>[] = []
  const overflows: OverflowSlot<T>[] = []
  for (const [group, list] of groups) {
    const lanes = list[0]?.lanes ?? 1
    if (lanes <= maxLanes) {
      visible.push(...list)
      continue
    }
    const keepLanes = Math.max(1, maxLanes - 1)
    const kept = list.filter(entry => entry.lane < keepLanes)
    const hidden = list.filter(entry => entry.lane >= keepLanes)
    for (const entry of kept) visible.push({ ...entry, lanes: maxLanes })
    if (hidden.length) {
      const start = Math.min(...hidden.map(entry => entry.start))
      const shownEnd = Math.max(...hidden.map(entry => entry.shownEnd))
      overflows.push({
        key: 'overflow-' + group,
        start,
        shownEnd,
        lane: keepLanes,
        lanes: maxLanes,
        hiddenCount: hidden.length,
        items: list.map(({ item, start: s, end: e }) => ({ item, start: s, end: e })),
      })
    }
  }
  return { visible, overflows }
}
