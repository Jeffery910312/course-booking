import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router'
import { initTheme } from './lib/theme'
import './style.css'

const app = createApp(App)
app.onUnmount(initTheme())
app.use(router).mount('#app')
if (import.meta.env.VITE_DEMO_MODE !== 'true' && import.meta.env.PROD && 'serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => { void navigator.serviceWorker.register(import.meta.env.BASE_URL + 'sw.js').catch(() => {}) })
}
