import type { AutoCancelSettings, Room, Session } from '../api/types'

export type CalendarItem = AutoCancelSettings & Pick<Session, 'id' | 'name' | 'starts_at' | 'ends_at' | 'status'> &
  Partial<Pick<Session, 'points_cost' | 'capacity' | 'booked_count' | 'room_id' | 'room_name'>>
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

export function layoutDay<T extends { start: number; end: number }>(entries: T[], max: number) {
  const positioned: (T & { shownEnd: number; lane: number; lanes: number })[] = []
  let groupStart = 0
  let ends: number[] = []
  let groupEnd = -1
  function finishGroup() {
    for (let index = groupStart; index < positioned.length; index++) positioned[index].lanes = ends.length
  }
  for (const entry of entries) {
    // Reserve enough height for the name and details even for short events.
    const shownEnd = Math.min(max, Math.max(entry.end, entry.start + 50))
    if (entry.start >= groupEnd) {
      finishGroup()
      groupStart = positioned.length
      ends = []
      groupEnd = -1
    }
    const free = ends.findIndex(end => end <= entry.start)
    const lane = free < 0 ? ends.length : free
    ends[lane] = shownEnd
    groupEnd = Math.max(groupEnd, shownEnd)
    positioned.push({ ...entry, shownEnd, lane, lanes: 1 })
  }
  finishGroup()
  return positioned
}
