import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

const RETAINED_MIGRATION_BACKUPS = 3

function safeName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 80) || 'workspace.sqlite'
}

/** Creates a transactionally consistent SQLite snapshot beside the workspace.
 * VACUUM INTO includes committed WAL content and never changes the live path. */
export function createMigrationBackup(database: DatabaseSync, databasePath: string, fromVersion: number, toVersion: number): string {
  if (!databasePath || databasePath === ':memory:') return ''
  const backupDirectory = join(dirname(databasePath), '.yishankanban-backups')
  mkdirSync(backupDirectory, { recursive: true })
  const identity = createHash('sha256').update(resolve(databasePath)).digest('hex').slice(0, 12)
  const prefix = `${safeName(basename(databasePath))}-${identity}-schema-`
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupPath = join(backupDirectory,
    `${prefix}${fromVersion}-to-${toVersion}-${timestamp}-${randomUUID().slice(0, 8)}.sqlite`)
  database.prepare('VACUUM INTO ?').run(backupPath)

  const existing = readdirSync(backupDirectory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.startsWith(prefix) && entry.name.endsWith('.sqlite'))
    .map((entry) => ({ name: entry.name, path: join(backupDirectory, entry.name) }))
    .sort((left, right) => right.name.localeCompare(left.name))
  for (const stale of existing.slice(RETAINED_MIGRATION_BACKUPS)) {
    try { if (existsSync(stale.path)) unlinkSync(stale.path) } catch { /* a stale backup must not invalidate the new snapshot */ }
  }
  return backupPath
}
