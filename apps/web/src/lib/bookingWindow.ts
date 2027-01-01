import { onMounted, onUnmounted, ref } from 'vue'
import type { BookingWindow } from '../api/types'

export function bookingState(item: BookingWindow, now = Date.now()) {
  if (item.booking_open_at && Date.parse(item.booking_open_at) > now) return 'upcoming'
  if (item.booking_close_at && Date.parse(item.booking_close_at) <= now) return 'closed'
  return 'open'
}
export function useBookingClock() {
  const now = ref(Date.now())
  let timer: number
  onMounted(() => { timer = window.setInterval(() => { now.value = Date.now() }, 1000) })
  onUnmounted(() => window.clearInterval(timer))
  return now
}
