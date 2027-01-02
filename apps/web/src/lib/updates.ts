import { shallowRef } from 'vue'

export const waitingWorker = shallowRef<ServiceWorker>()
export async function registerUpdates() {
  try {
    const service = navigator.serviceWorker
    const registration = await service.register(import.meta.env.BASE_URL + 'sw.js', { updateViaCache: 'none' })
    const check = () => {
      if (service.controller && registration.waiting) waitingWorker.value = registration.waiting
    }
    const installing = () => registration.installing?.addEventListener('statechange', check)
    registration.addEventListener('updatefound', installing)
    installing()
    check()
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && navigator.onLine) void registration.update().catch(() => {})
    })
  } catch { /* The online application also works without a worker. */ }
}

export function applyUpdate() {
  if (!waitingWorker.value) return
  navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true })
  waitingWorker.value.postMessage('SKIP_WAITING')
  waitingWorker.value = undefined
}
