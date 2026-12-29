import type { AutoCancelSettings } from '../api/types'

const shortTaipei = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

export function autoCancelNotice(session?: AutoCancelSettings) {
  if (!session?.min_attendees || !session.auto_cancel_at) return ''
  const parts = shortTaipei.formatToParts(new Date(session.auto_cancel_at))
  const part = (name: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === name)?.value ?? ''
  return '開班門檻 ' + session.min_attendees + ' 人・未達將於 ' + part('month') + '/' + part('day') +
    ' ' + part('hour') + ':' + part('minute') + ' 自動停課退點'
}
