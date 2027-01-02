import { createApp } from 'vue'
import { registerUpdates } from './lib/updates'
import App from './App.vue'
import { router } from './router'
import { initTheme } from './lib/theme'
import './style.css'

window.addEventListener('vite:preloadError', event => {
  if (!navigator.onLine || history.state?.chunkRetried) return
  event.preventDefault()
  history.replaceState({ ...history.state, chunkRetried: true }, '')
  window.location.reload()
})

const app = createApp(App)
const stopTheme = initTheme()
if (typeof app.onUnmount === 'function') app.onUnmount(stopTheme)
app.use(router).mount('#app')
if (import.meta.env.VITE_DEMO_MODE !== 'true' && import.meta.env.PROD && 'serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', registerUpdates)
}
