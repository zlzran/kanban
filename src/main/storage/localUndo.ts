import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { getDatabaseInfo } from './databaseManager'

// Device-only. Never place undo data alongside a shared or exported workspace.
function location() {
  const { workspaceId, path } = getDatabaseInfo()
  const key = createHash('sha256').update(JSON.stringify([workspaceId, path])).digest('hex')
  const directory = join(app.getPath('userData'), 'undo-v1')
  return { key, directory, file: join(directory, key + '.json') }
}

export function loadLocalUndo(): { key: string; data: string | null } {
  const { key, file } = location()
  try {
    return { key, data: readFileSync(file, 'utf8') }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { key, data: null }
    throw error
  }
}

export function saveLocalUndo(scope: unknown, data: unknown): boolean {
  const { key, directory, file } = location()
  if (scope !== key) return false
  if (data === null) {
    rmSync(file, { force: true })
    return true
  }
  if (typeof data !== 'string' || data.length > 4_194_304) return false
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  writeFileSync(file + '.tmp', data, { mode: 0o600 })
  renameSync(file + '.tmp', file)
  return true
}
