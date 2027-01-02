import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vue from '@vitejs/plugin-vue'
import { createHash } from 'node:crypto'
import { defineConfig, loadEnv, transformWithEsbuild, type Plugin } from 'vite'

function offlineShell(): Plugin {
  return {
    name: 'booking-offline-shell',
    apply: 'build',
    enforce: 'post',
    generateBundle: { order: 'post', handler(_options, bundle) {
      const files = ['/', '/icon.svg', '/icon-192.png', '/icon-512.png', '/manifest.webmanifest', ...Object.keys(bundle).filter(name => name.startsWith('assets/')).map(name => `/${name}`)].sort()
      const hash = createHash('sha256')
      for (const url of files) {
        const name = url === '/' ? 'index.html' : url.slice(1)
        const entry = bundle[name]
        const bytes = entry ? (entry.type === 'chunk' ? entry.code : entry.source) : readFileSync(resolve('public', name))
        hash.update(name).update(bytes)
      }
      const version = hash.digest('hex').slice(0, 24)
      this.emitFile({
        type: 'asset', fileName: 'sw.js', source: `
const name = 'booking-shell-${version}';
const files = ${JSON.stringify(files)};
self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
});
self.addEventListener('install', event => event.waitUntil(caches.open(name).then(cache => cache.addAll(files.map(url => new Request(url, { cache:'reload' }))))));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('booking-shell-') && key !== name).map(key => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || /^\\/(api|health)(\\/|$)/.test(url.pathname)) return;
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => caches.open(name).then(cache => cache.match('/'))));
  } else if (files.includes(url.pathname)) {
    event.respondWith(caches.open(name).then(cache => cache.match(event.request)).then(response => response || fetch(event.request)));
  }
});`,
      })
    } },
  }
}

const backend = 'http://127.0.0.1:3000'

function excludeDemoImports(): Plugin {
  return {
    name: 'exclude-demo-imports',
    enforce: 'pre',
    apply: 'build',
    transform(code, id) {
      if (!id.endsWith('/src/api/client.ts')) return
      // Remove dead dynamic imports before Rollup discovers and names lazy chunks.
      return transformWithEsbuild(code, id, {
        loader: 'ts',
        minifySyntax: true,
        define: { 'import.meta.env.VITE_DEMO_MODE': JSON.stringify('false') },
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  const demo = (process.env.VITE_DEMO_MODE ?? loadEnv(mode, process.cwd()).VITE_DEMO_MODE) === 'true'
  return {
    base: process.env.VITE_BASE || '/',
    build: { outDir: process.env.VITE_OUT_DIR || 'dist' },
    plugins: [vue(), ...(demo ? [] : [excludeDemoImports(), offlineShell()])],
    server: { proxy: { '/api': backend, '/health': backend } },
  }
})
