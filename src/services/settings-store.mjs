import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const DEFAULT_SETTINGS = Object.freeze({
  schemaVersion: 2,
  workspaceRoot: null,
  closeBehavior: 'background',
  notificationsEnabled: true,
  dshLaunchMode: 'npx',
  dshSourcePath: null,
})

export function normalizeSettings(value = {}) {
  return {
    schemaVersion: 2,
    workspaceRoot: typeof value.workspaceRoot === 'string' && value.workspaceRoot.trim()
      ? path.resolve(value.workspaceRoot)
      : null,
    closeBehavior: value.closeBehavior === 'quit' ? 'quit' : 'background',
    notificationsEnabled: value.notificationsEnabled !== false,
    dshLaunchMode: value.dshLaunchMode === 'source' ? 'source' : 'npx',
    dshSourcePath: typeof value.dshSourcePath === 'string' && value.dshSourcePath.trim()
      ? path.resolve(value.dshSourcePath)
      : null,
  }
}

export class SettingsStore {
  constructor(filePath) {
    this.filePath = filePath
    this.value = { ...DEFAULT_SETTINGS }
  }

  async load() {
    try {
      const raw = JSON.parse(await readFile(this.filePath, 'utf8'))
      this.value = normalizeSettings(raw)
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
      this.value = { ...DEFAULT_SETTINGS }
    }
    return this.snapshot()
  }

  snapshot() {
    return { ...this.value }
  }

  async update(patch) {
    this.value = normalizeSettings({ ...this.value, ...patch })
    await mkdir(path.dirname(this.filePath), { recursive: true })
    const temporaryPath = `${this.filePath}.${process.pid}.tmp`
    await writeFile(temporaryPath, `${JSON.stringify(this.value, null, 2)}\n`, 'utf8')
    await rename(temporaryPath, this.filePath)
    return this.snapshot()
  }
}
