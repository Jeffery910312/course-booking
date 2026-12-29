import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const vite = fileURLToPath(new URL('./node_modules/vite/bin/vite.js', import.meta.url))
const result = spawnSync(process.execPath, [vite, 'build'], {
  cwd: fileURLToPath(new URL('.', import.meta.url)),
  stdio: 'inherit',
  env: { ...process.env, VITE_DEMO_MODE: 'true', VITE_BASE: process.env.VITE_BASE || './', VITE_OUT_DIR: 'dist-pages' },
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
