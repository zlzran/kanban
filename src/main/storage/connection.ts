// Mutable global DB connection + open/close helpers. Everything here is
// intentionally tiny: connection plumbing, not SQL.

import { access } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { mainLocalize } from '../system/localize'
import { ensureSchema } from './schema'
import { CURRENT_SCHEMA_VERSION, migrateSchema, readSchemaVersion } from './migrations/runner'
import { createMigrationBackup } from './migrations/backup'

// Singletons mutated only by databaseManager.ts & initializeStorage().
export let database: DatabaseSync | null = null
export let databasePath = ''
export let defaultDatabasePath = ''
export let settingsPath = ''

export function setDatabase(value: DatabaseSync | null): void { database = value }
export function setDatabasePath(value: string): void { databasePath = value }
export function setDefaultDatabasePath(value: string): void { defaultDatabasePath = value }
export function setSettingsPath(value: string): void { settingsPath = value }

export async function pathExists(filePath: string): Promise<boolean> {
  try { await access(filePath); return true } catch { return false }
}

export function inImmediateTransaction<T>(target: DatabaseSync, operation: () => T): T {
  if (target.isTransaction) return operation()
  target.exec('BEGIN IMMEDIATE')
  try {
    const result = operation()
    target.exec('COMMIT')
    return result
  } catch (error) {
    try { target.exec('ROLLBACK') } catch { /* transaction already closed */ }
    throw error
  }
}

export function parseStoredNumberArray(value: string | null | undefined, minimum: number, maximum: number): number[] {
  try {
    const parsed = JSON.parse(value || '[]') as unknown
    if (!Array.isArray(parsed)) return []
    return [...new Set(parsed.map(Number).filter((item) => Number.isInteger(item) && item >= minimum && item <= maximum))].sort((a, b) => a - b)
  } catch {
    return []
  }
}

export function openDatabase(filePath: string): DatabaseSync {
  const target = new DatabaseSync(filePath)
  try {
    const version = readSchemaVersion(target)
    if (version < CURRENT_SCHEMA_VERSION && target.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='cards'").get()) {
      createMigrationBackup(target, filePath, version, CURRENT_SCHEMA_VERSION)
    }
    migrateSchema(target, ensureSchema)
    return target
  } catch (error) {
    target.close()
    throw error
  }
}

function validateYishanKanbanDatabase(target: DatabaseSync): void {
  const tables = target.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name IN ('metadata', 'boards', 'cards', 'workspace_items')
  `).all() as unknown as Array<{ name: string }>
  if (tables.length !== 3) throw new Error(mainLocalize('所选文件不是移山看板数据库', 'The selected file is not a Yishan Kanban database'))
}

export function inspectExistingYishanKanbanDatabase(filePath: string): DatabaseSync {
  const target = new DatabaseSync(filePath)
  try {
    validateYishanKanbanDatabase(target)
    return target
  } catch (error) {
    target.close()
    throw error
  }
}

export function openExistingYishanKanbanDatabase(filePath: string, onBackup?: (file: string) => void): DatabaseSync {
  const target = new DatabaseSync(filePath)
  try {
    validateYishanKanbanDatabase(target)
    const schemaVersion = readSchemaVersion(target)
    if (schemaVersion < CURRENT_SCHEMA_VERSION) {
      const file = createMigrationBackup(target, filePath, schemaVersion, CURRENT_SCHEMA_VERSION)
      onBackup?.(file)
    }
    migrateSchema(target, ensureSchema)
    return target
  } catch (error) {
    target.close()
    throw error
  }
}

export function currentDatabase(): DatabaseSync {
  if (!database) throw new Error('SQLite storage is not initialized')
  return database
}

export function getDatabaseInfo(): { path: string; defaultPath: string; customized: boolean } {
  return { path: databasePath, defaultPath: defaultDatabasePath, customized: databasePath !== defaultDatabasePath }
}

export function closeStorage(): void {
  database?.close()
  database = null
}
