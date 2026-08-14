import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const asar = require('@electron/asar')
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = path.resolve(SCRIPT_DIR, '..')
const applicationDir = path.resolve(process.argv[2] ?? path.join(PROJECT_ROOT, 'release', 'win-unpacked'))
const executablePath = path.join(applicationDir, 'DSH Desktop.exe')
const asarPath = path.join(applicationDir, 'resources', 'app.asar')

for (const required of [executablePath, asarPath]) {
  if (!existsSync(required)) throw new Error(`Packaged artifact is missing: ${required}`)
}

const files = asar.listPackage(asarPath).map(file => file.replaceAll('\\', '/'))
const requiredFiles = [
  '/package.json',
  '/desktop.config.json',
  '/src/main.mjs',
  '/src/services/dsh-locator.mjs',
  '/src/services/notification-adapter.mjs',
]
const missing = requiredFiles.filter(file => !files.includes(file))
if (missing.length > 0) throw new Error(`Packaged application is incomplete: ${missing.join(', ')}`)

const forbidden = files.filter(file => (
  file.includes('/node_modules/@deepseek-ai/dsh')
  || file.endsWith('/src/dsh-runner.mjs')
  || file.includes('/.desktop-data/')
))
if (forbidden.length > 0) {
  throw new Error(`External DSH was accidentally bundled:\n${forbidden.join('\n')}`)
}

console.log(`Packaged runtime verification passed (${files.length} ASAR entries; external DSH is not bundled).`)
