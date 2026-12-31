import { studio } from './branding'
import { dateTime } from './format'

export interface CalendarEvent {
  id: string
  title: string
  teacher?: string | null
  room?: string | null
  startsAt: string
  endsAt: string
  freeCancelUntil?: string
}

function escapeText(value: string) {
  return value.replaceAll('\\', '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/[;,]/g, '\\$&')
}
const utc = (value: string) => new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
const description = (event: CalendarEvent) => [
  studio.value.studio_name,
  studio.value.contact_address,
  event.teacher ? '授課老師：' + event.teacher : '',
  event.freeCancelUntil ? '免費取消截止（台北時間）：' + dateTime(event.freeCancelUntil) : '',
].filter(Boolean).join('\n')

function fold(line: string) {
  const encoder = new TextEncoder()
  const parts: string[] = []
  let current = '', bytes = 0
  for (const character of line) {
    const length = encoder.encode(character).length
    if (bytes + length > 75) { parts.push(current); current = ' '; bytes = 1 }
    current += character
    bytes += length
  }
  return [...parts, current].join('\r\n')
}

export function calendarFile(event: CalendarEvent, created = new Date()) {
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Course Booking//Calendar//ZH-TW', 'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT', 'UID:' + escapeText(event.id) + '@course-booking', 'DTSTAMP:' + utc(created.toISOString()),
    'DTSTART:' + utc(event.startsAt), 'DTEND:' + utc(event.endsAt), 'SUMMARY:' + escapeText(event.title),
    'LOCATION:' + escapeText(event.room ?? ''), 'DESCRIPTION:' + escapeText(description(event)),
    'BEGIN:VALARM', 'TRIGGER:-PT60M', 'ACTION:DISPLAY', 'DESCRIPTION:' + escapeText(event.title), 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ].map(fold).join('\r\n') + '\r\n'
}

export function googleCalendarUrl(event: CalendarEvent) {
  const params = new URLSearchParams({
    action: 'TEMPLATE', text: event.title, dates: utc(event.startsAt) + '/' + utc(event.endsAt),
    details: description(event), location: event.room ?? '', ctz: 'Asia/Taipei',
  })
  return 'https://calendar.google.com/calendar/render?' + params
}

export function downloadCalendar(event: CalendarEvent) {
  const url = URL.createObjectURL(new Blob([calendarFile(event)], { type: 'text/calendar;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'booking-' + event.id.replace(/[^a-z\d-]/gi, '').slice(0, 60) + '.ics'
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
