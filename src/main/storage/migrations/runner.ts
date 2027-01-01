import { ensureCardIndexes } from './cardIndexes'
import type { DatabaseSync } from 'node:sqlite'
import { splitItems, verifySplitItems, recurrenceTriggersSQL } from './004SplitItems'
import { mainLocalize } from '../../system/localize'
import type { SchemaMigration, SchemaMigrationResult } from './types'
import { noteBlockMetadataMigration } from './002NoteBlockMetadata'
import { ensureNoteVersionSchema, ensureReminderSchema } from '../schema'
import { workspaceSchemaVersion } from '../../../application/kernel/generated/v1'

/** Version 1 freezes the complete schema produced by the historical
 * ensureSchema implementation. Every future structural change must be a new
 * entry in MIGRATIONS instead of another conditional ALTER in schema.ts. */
export const CURRENT_SCHEMA_VERSION = workspaceSchemaVersion

const MIGRATIONS: readonly SchemaMigration[] = [{
  ...noteBlockMetadataMigration,
  migrate(database) {
    ensureNoteVersionSchema(database)
    noteBlockMetadataMigration.migrate(database)
  }
}, {
  version: 3,
  name: 'fixed_and_snoozed_reminders',
  migrate: ensureReminderSchema,
  verify(database) {
    database.prepare('SELECT original_trigger_at FROM reminders LIMIT 0').all()
    database.prepare('SELECT specs_json FROM card_reminder_settings LIMIT 0').all()
    const legacy = database.prepare(`SELECT 1 FROM sqlite_master WHERE name IN ('reminders','reminder_activity')
      AND instr(lower(sql),'check')>0 AND instr(sql,?)=0`).get("'at'")
    if (legacy) throw new Error('Reminder anchor migration incomplete')
  }
}, {
  version: 4,
  name: 'split_workspace_items',
  migrate(database) {
    // An isolated development build used version 3 for recurrence before
    // reminder support landed. Preserve its policy and complete that step.
    if (database.prepare("SELECT 1 FROM schema_migrations WHERE version=3 AND name='recurrence_policy'").get()) {
      ensureReminderSchema(database)
    }
    splitItems(database)
  },
  verify: verifySplitItems
}, {
  version: 5,
  name: 'recurrence_policy',
  migrate(database) {
    if (!database.prepare("SELECT 1 FROM pragma_table_info('workspace_items') WHERE name='repeat_policy'").get()) {
      database.exec('ALTER TABLE workspace_items ADD COLUMN repeat_policy TEXT')
    }
    database.exec(recurrenceTriggersSQL)
  },
  verify(database) { database.prepare('SELECT repeat_policy FROM cards LIMIT 0').all() }
}, {
  version: 6,
  name: 'habit_checkin_target',
  migrate(database) {
    if (!database.prepare("SELECT 1 FROM pragma_table_info('habit_checkins') WHERE name='target_at_checkin'").get()) {
      database.exec('ALTER TABLE habit_checkins ADD COLUMN target_at_checkin REAL')
    }
  },
  verify(database) { database.prepare('SELECT target_at_checkin FROM habit_checkins LIMIT 0').all() }
}]

export class WorkspaceSchemaTooNewError extends Error {
  readonly databaseVersion: number
  readonly supportedVersion: number

  constructor(databaseVersion: number, supportedVersion: number) {
    super(mainLocalize(
      `此工作区已由更新版本的移山看板升级（数据版本 ${databaseVersion}），当前版本仅支持到 ${supportedVersion}。请升级应用后重试。`,
      `This workspace was upgraded by a newer version of Yishan Kanban (schema ${databaseVersion}); this app supports up to ${supportedVersion}. Update the app and try again.`
    ))
    this.name = 'WorkspaceSchemaTooNewError'
    this.databaseVersion = databaseVersion
    this.supportedVersion = supportedVersion
  }
}

function tableExists(database: DatabaseSync, table: string): boolean {
  return Boolean(database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=? LIMIT 1").get(table))
}

function metadataVersion(database: DatabaseSync): number {
  if (!tableExists(database, 'metadata')) return 0
  const row = database.prepare("SELECT value FROM metadata WHERE key='schema_version'").get() as { value?: string } | undefined
  const version = Number(row?.value || 0)
  return Number.isInteger(version) && version > 0 ? version : 0
}

function migrationTableVersion(database: DatabaseSync): number {
  if (!tableExists(database, 'schema_migrations')) return 0
  const row = database.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version?: number | null } | undefined
  const version = Number(row?.version || 0)
  return Number.isInteger(version) && version > 0 ? version : 0
}

export function readSchemaVersion(database: DatabaseSync): number {
  const declared = Math.max(metadataVersion(database), migrationTableVersion(database))
  const pragma = Number(database.prepare('PRAGMA user_version').get()?.user_version)
  // Older files can have an unrelated SQLite user_version. It can veto a
  // downgrade, but must never let a file skip a required migration.
  return pragma > CURRENT_SCHEMA_VERSION ? Math.max(pragma, declared) : declared
}

function ensureMigrationTable(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `)
}

function recordMigration(database: DatabaseSync, version: number, name: string): void {
  const appliedAt = new Date().toISOString()
  database.prepare(`INSERT OR IGNORE INTO schema_migrations(version,name,applied_at) VALUES(?,?,?)`)
    .run(version, name, appliedAt)
  database.prepare(`INSERT INTO metadata(key,value) VALUES('schema_version',?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(String(version))
  database.exec(`PRAGMA user_version = ${version}`)
}

function verifyCurrentBaseline(database: DatabaseSync): void {
  for (const table of ['metadata', 'projects', 'boards', 'cards', 'app_state']) {
    if (!tableExists(database, table) && !(table === 'cards' && tableExists(database, 'workspace_items'))) throw new Error(`Missing baseline table: ${table}`)
  }
  const cardColumns = new Set((database.prepare('PRAGMA table_info(cards)').all() as unknown as Array<{ name: string }>).map((column) => column.name))
  for (const column of ['card_type', 'execution_status', 'lifecycle_status', 'record_version', 'sync_revision']) {
    if (!cardColumns.has(column)) throw new Error(`Missing baseline cards column: ${column}`)
  }
  const foreignKeyFailure = database.prepare('PRAGMA foreign_key_check').get()
  if (foreignKeyFailure) throw new Error('Foreign key verification failed after schema migration')
}

export function applyVersionedMigration(database: DatabaseSync, migration: SchemaMigration): void {
  database.exec('BEGIN IMMEDIATE')
  try {
    migration.migrate(database)
    migration.verify(database)
    recordMigration(database, migration.version, migration.name)
    database.exec('COMMIT')
  } catch (error) {
    try { database.exec('ROLLBACK') } catch { /* preserve the migration error */ }
    throw error
  }
}

/**
 * Upgrades a newly-created or historical workspace to the current schema.
 * The legacy baseline owns its internal transactions, so it is deliberately
 * recorded only after it has completed and passed verification. All migrations
 * after v1 are independently transactional.
 */
export function migrateSchema(database: DatabaseSync, applyLegacyBaseline: (database: DatabaseSync) => void): SchemaMigrationResult {
  const declaredVersion = readSchemaVersion(database)
  if (declaredVersion > CURRENT_SCHEMA_VERSION) {
    throw new WorkspaceSchemaTooNewError(declaredVersion, CURRENT_SCHEMA_VERSION)
  }

  ensureMigrationTable(database)
  let currentVersion = readSchemaVersion(database)
  const fromVersion = currentVersion
  const appliedVersions: number[] = []
  let legacyBaselineApplied = false

  if (currentVersion === 0) {
    applyLegacyBaseline(database)
    verifyCurrentBaseline(database)
    database.exec('BEGIN IMMEDIATE')
    try {
      recordMigration(database, 1, 'legacy_baseline')
      database.exec('COMMIT')
    } catch (error) {
      try { database.exec('ROLLBACK') } catch { /* preserve the migration error */ }
      throw error
    }
    currentVersion = 1
    legacyBaselineApplied = true
    appliedVersions.push(1)
  }

  for (const migration of MIGRATIONS) {
    if (migration.version <= currentVersion) continue
    if (migration.version > CURRENT_SCHEMA_VERSION) break
    applyVersionedMigration(database, migration)
    currentVersion = migration.version
    appliedVersions.push(migration.version)
  }

  if (currentVersion !== CURRENT_SCHEMA_VERSION) {
    throw new Error(`No migration path from schema ${currentVersion} to ${CURRENT_SCHEMA_VERSION}`)
  }
  verifyCurrentBaseline(database)
  verifySplitItems(database)
  if (!database.prepare("SELECT 1 FROM pragma_table_info('focus_records') WHERE name='journal'").get()) {
    database.exec('ALTER TABLE focus_records ADD COLUMN journal TEXT')
  }
  // Validate the actual cross-platform columns even if the version was already recorded.
  noteBlockMetadataMigration.verify(database)
  database.prepare("SELECT repeat_policy FROM cards LIMIT 0").all()
  database.prepare('SELECT target_at_checkin FROM habit_checkins LIMIT 0').all()
  database.prepare('SELECT asset_manifest_json FROM note_versions LIMIT 0').all()
  ensureCardIndexes(database)
  return { fromVersion, toVersion: currentVersion, appliedVersions, legacyBaselineApplied }
}
