import type { LineConfig } from '../api/types'

interface Sdk { init(options: { liffId: string }): Promise<void>; getIDToken(): string | null }
const sdk = () => (window as Window & { liff?: Sdk }).liff
let pending: Promise<Sdk> | undefined
let initialized: Promise<void> | undefined
let attempted = false
export const inLine = () => /Line\//i.test(navigator.userAgent)
export const liffAvailable = (config?: LineConfig) => Boolean(config?.liff_enabled && config.liff_id && inLine() && navigator.onLine)

function load() {
  const existing = sdk()
  if (existing) return Promise.resolve(existing)
  pending ??= new Promise<Sdk>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://static.line-scdn.net/liff/edge/2/sdk.js'
    script.async = true
    const fail = () => { clearTimeout(timer); script.remove(); reject(new Error('LIFF SDK 無法載入。')) }
    const timer = window.setTimeout(fail, 5000)
    script.onerror = fail
    script.onload = () => {
      const client = sdk()
      if (!client) return fail()
      clearTimeout(timer)
      resolve(client)
    }
    document.head.append(script)
  }).catch(error => { pending = undefined; throw error })
  return pending
}

export async function liffToken(config?: LineConfig, automatic = false) {
  if (!config?.liff_id || !liffAvailable(config) || (automatic && attempted)) return null
  attempted = true
  let timer: number | undefined
  try {
    const client = await load()
    initialized ??= client.init({ liffId: config.liff_id })
    await Promise.race([initialized, new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error('LIFF 初始化逾時。')), 5000)
    })])
    return client.getIDToken()
  } catch {
    initialized = undefined
    return null
  } finally { window.clearTimeout(timer) }
}
