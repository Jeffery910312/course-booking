import { formatUnits } from '@booking/shared'
import { decimalToMinor, localInput, taipeiISO } from './format'
import type { Row } from '../api/types'
import { minuteLabel } from './calendar'

export type FormValue = string | boolean
export type FormState = Record<string, FormValue>
export type Option = { value: string; label: string }
export interface Field {
  key: string
  label: string
  type?: 'text' | 'email' | 'integer' | 'decimal' | 'date' | 'datetime' | 'time' | 'select' | 'check' | 'textarea'
  options?: Option[]
  initial?: FormValue
  optional?: boolean
  min?: number
  max?: number
  maxlength?: number
  emptyValue?: string | null
  hint?: string
  visible?: (values: FormState) => boolean
}
export const select = (key: string, label: string, options: Option[], optional = false): Field => ({ key, label, options, optional, type: 'select' })
export const decimal = (key: string, label: string, optional = false): Field => ({ key, label, optional, type: 'decimal' })
export const integer = (key: string, label: string, min = 0, max?: number): Field => ({ key, label, min, max, type: 'integer' })
export const dateTimeField = (key: string, label: string, optional = false): Field => ({ key, label, type: 'datetime', optional })
export const reason: Field = { key: 'reason', label: '操作原因', type: 'textarea', maxlength: 240 }
export const textField = (key: string, label: string, optional = false): Field => ({ key, label, optional })
export const options = (items: Row[], label = 'name'): Option[] => items.map(item => ({ value: item.id, label: String(item[label] ?? item.id) }))
export const option = (value: string, label: string) => ({ value, label })

export function initialValues(fields: Field[], row?: Record<string, unknown>): FormState {
  return Object.fromEntries(fields.map(field => {
    const value = row?.[field.key]
    if (value == null || value === '') return [field.key, field.initial ?? (field.type === 'check' ? false : '')]
    if (field.type === 'decimal') return [field.key, formatUnits(BigInt(String(value)))]
    if (field.type === 'datetime') return [field.key, localInput(String(value))]
    if (field.type === 'time') return [field.key, minuteLabel(Number(value))]
    if (field.type === 'check') return [field.key, value === true]
    return [field.key, String(value)]
  }))
}

export function formBody(fields: Field[], values: FormState): Record<string, string | number | boolean | null> {
  const body: Record<string, string | number | boolean | null> = {}
  for (const field of fields) {
    if (field.visible && !field.visible(values)) continue
    if (field.type === 'check') { body[field.key] = values[field.key] === true; continue }
    const value = String(values[field.key] ?? '').trim()
    if (!value) {
      if (field.emptyValue !== undefined) { body[field.key] = field.emptyValue; continue }
      if (field.optional) continue
      throw new Error('請填寫' + field.label + '。')
    }
    if (field.type === 'integer') {
      const count = Number(value)
      if (!Number.isSafeInteger(count) || count < (field.min ?? Number.MIN_SAFE_INTEGER) || count > (field.max ?? Number.MAX_SAFE_INTEGER)) {
        throw new Error(field.label + '超出支援範圍。')
      }
      body[field.key] = count
    } else if (field.type === 'decimal') body[field.key] = decimalToMinor(value)
    else if (field.type === 'datetime') body[field.key] = taipeiISO(value)
    else if (field.type === 'time') {
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error('請輸入有效的 24 小時時間。')
      const [hour, minute] = value.split(':').map(Number)
      body[field.key] = hour * 60 + minute
    }
    else body[field.key] = value
  }
  return body
}
