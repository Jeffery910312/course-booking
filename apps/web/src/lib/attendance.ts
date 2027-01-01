import { computed, ref } from 'vue'
import { getWithHeaders, RequestError, write } from '../api/client'
import type { Attendance } from '../api/types'
import { useLatestRequest } from './state'

export function useAttendance(base: '/admin' | '/teachers/me') {
  const roster = useLatestRequest<{ data: Attendance[]; headers: Headers }>()
  const students = ref<Attendance[]>([])
  const choices = ref<Record<string, string>>({})
  const loadedId = ref('')
  const confirming = ref(false)
  let digest: string | undefined
  const records = computed(() => students.value.flatMap(item => {
    const status = choices.value[item.booking_id]
    return status !== item.status && (status === 'ATTENDED' || status === 'NO_SHOW')
      ? [{ booking_id: item.booking_id, status }] : []
  }))
  const attended = computed(() => students.value.filter(item => item.status === 'ATTENDED').length)
  const absent = computed(() => students.value.filter(item => item.status === 'NO_SHOW').length)
  const blocked = computed(() => !loadedId.value || roster.busy.value || !!roster.error.value ||
    !!records.value.length || attended.value + absent.value !== students.value.length)
  const summary = computed(() => '總人數 ' + students.value.length + ' 人 ・ 已出席 ' + attended.value + ' 人 ・ 未到 ' + absent.value + ' 人')
  function load(id: string) {
    confirming.value = false
    loadedId.value = ''
    digest = undefined
    students.value = []
    choices.value = {}
    roster.reset()
    if (!id) return
    return roster.load(() => getWithHeaders<Attendance[]>(base + '/sessions/' + id + '/students'), ({ data, headers }) => {
      students.value = data
      choices.value = Object.fromEntries(data.map(item => [item.booking_id, item.status ?? '']))
      digest = headers.get('x-attendance-digest') || undefined
      loadedId.value = id
    })
  }
  async function complete(id: string) {
    if (!confirming.value || blocked.value || id !== loadedId.value) return false
    try {
      await write(base + '/sessions/' + id + '/complete', { expected_attendance_digest: digest })
      confirming.value = false
      loadedId.value = ''
      return true
    } catch (error) {
      if (!(error instanceof RequestError && error.code === 'ATTENDANCE_CHANGED') || id !== loadedId.value) throw error
      await load(id)
      if (loadedId.value === id) throw new Error('點名名單已被其他人更新，已為您重新載入最新名單，請核對後再完課')
      throw error
    }
  }
  return { roster, students, choices, records, blocked, summary, confirming, load, complete }
}
