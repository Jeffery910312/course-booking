import { shallowRef } from 'vue'
import { write } from '../api/client'
import type { Field, FormState } from './forms'

interface CommandOptions {
  title: string
  description?: string
  button?: string
  destructive?: boolean
  fields?: Field[]
  initial?: Record<string, unknown>
  editField?: (key: string, values: FormState) => void
}
export function useCommand() {
  const command = shallowRef<(CommandOptions & { submit: (body: Record<string, unknown>) => Promise<void> })>()
  function confirm(options: CommandOptions, submit: (body: Record<string, unknown>) => Promise<void>) {
    command.value = { ...options, submit }
  }
  function post<T = unknown>(path: string, options: CommandOptions, done: (result: T) => void | Promise<void>) {
    confirm(options, async body => { await done(await write<T>(path, body)) })
  }
  return { command, confirm, post }
}
