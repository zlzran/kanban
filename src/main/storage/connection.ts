// Mutable global DB connection + open/close helpers. Everything here is
// intentionally tiny: connection plumbing, not SQL.

import { access } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { mainLocalize } from '../system/localize'
import { ensureSchema } from './schema'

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
  ensureSchema(target)
  return target
}

function validateVistaskDatabase(target: DatabaseSync): void {
  const tables = target.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name IN ('metadata', 'boards', 'cards')
  `).all() as unknown as Array<{ name: string }>
  if (tables.length !== 3) throw new Error(mainLocalize('所选文件不是 Vistask 数据库', 'The selected file is not a Vistask database'))
}

export function inspectExistingVistaskDatabase(filePath: string): DatabaseSync {
  const target = new DatabaseSync(filePath)
  try {
    validateVistaskDatabase(target)
    return target
  } catch (error) {
    target.close()
    throw error
  }
}

export function openExistingVistaskDatabase(filePath: string): DatabaseSync {
  const target = new DatabaseSync(filePath)
  try {
    validateVistaskDatabase(target)
    ensureSchema(target)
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
