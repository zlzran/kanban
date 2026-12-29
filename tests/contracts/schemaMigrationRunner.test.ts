import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { ensureSchema } from '../../src/main/storage/schema'
import { applyVersionedMigration, CURRENT_SCHEMA_VERSION, migrateSchema, readSchemaVersion, WorkspaceSchemaTooNewError } from '../../src/main/storage/migrations/runner'

test('an unversioned workspace is normalized and recorded as the v1 baseline once', () => {
  const database = new DatabaseSync(':memory:')
  try {
    const first = migrateSchema(database, ensureSchema)
    assert.deepEqual(first, { fromVersion: 0, toVersion: CURRENT_SCHEMA_VERSION, appliedVersions: [1, 2, 3, 4, 5, 6], legacyBaselineApplied: true })
    assert.equal(readSchemaVersion(database), CURRENT_SCHEMA_VERSION)
    assert.deepEqual((database.prepare('SELECT version,name FROM schema_migrations ORDER BY version').all() as unknown as Array<{ version: number; name: string }>)
      .map((row) => ({ ...row })), [
      { version: 1, name: 'legacy_baseline' },
      { version: 2, name: 'note_block_metadata' },
      { version: 3, name: 'fixed_and_snoozed_reminders' },
      { version: 4, name: 'split_workspace_items' },
      { version: 5, name: 'recurrence_policy' },
      { version: 6, name: 'habit_checkin_target' }
    ])

    const second = migrateSchema(database, () => { throw new Error('baseline must not run twice') })
    assert.deepEqual(second, { fromVersion: CURRENT_SCHEMA_VERSION, toVersion: CURRENT_SCHEMA_VERSION, appliedVersions: [], legacyBaselineApplied: false })
  } finally {
    database.close()
  }
})

test('a version marker cannot hide a missing shared block column', () => {
  const database = new DatabaseSync(':memory:')
  try {
    migrateSchema(database, ensureSchema)
    database.exec('ALTER TABLE note_blocks RENAME COLUMN memo TO missing_memo')
    assert.throws(() => migrateSchema(database, ensureSchema), /memo/)
  } finally { database.close() }
})

test('a workspace from a newer schema is rejected before it is mutated', () => {
  const database = new DatabaseSync(':memory:')
  try {
    database.exec("CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL); INSERT INTO metadata VALUES('schema_version','99')")
    assert.throws(() => migrateSchema(database, ensureSchema), (error: unknown) => {
      assert.ok(error instanceof WorkspaceSchemaTooNewError)
      assert.equal(error.databaseVersion, 99)
      return true
    })
    assert.equal(database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get(), undefined)
  } finally {
    database.close()
  }
})

test('a failed numbered migration rolls back its schema and version record', () => {
  const database = new DatabaseSync(':memory:')
  try {
    migrateSchema(database, ensureSchema)
    assert.throws(() => applyVersionedMigration(database, {
      version: CURRENT_SCHEMA_VERSION + 1,
      name: 'failing_migration',
      migrate(target) { target.exec('CREATE TABLE should_rollback(id TEXT PRIMARY KEY)') },
      verify() { throw new Error('verification failed') }
    }), /verification failed/)
    assert.equal(database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='should_rollback'").get(), undefined)
    assert.equal(readSchemaVersion(database), CURRENT_SCHEMA_VERSION)
  } finally {
    database.close()
  }
})

test('v5 habit measurements keep completion and notes without inventing past targets', () => {
  const db = new DatabaseSync(':memory:')
  try {
    migrateSchema(db, ensureSchema)
    db.exec(`ALTER TABLE habit_checkins DROP COLUMN target_at_checkin;
      DELETE FROM schema_migrations WHERE version=6;
      UPDATE metadata SET value='5' WHERE key='schema_version';
      PRAGMA user_version=5;
      INSERT INTO habits(id,title,target_value,start_date,created_at,updated_at) VALUES('h','跑步',30,'2024-01-01','a','a');
      INSERT INTO habit_checkins(habit_id,date,value,completed,note,updated_at,record_version)
        VALUES('h','2024-03-01',10,1,'完成当时目标','b',8)`)
    assert.deepEqual(migrateSchema(db, ensureSchema).appliedVersions, [6])
    assert.deepEqual(migrateSchema(db, ensureSchema).appliedVersions, [])
    assert.deepEqual({ ...db.prepare('SELECT value,completed,note,record_version,target_at_checkin FROM habit_checkins').get() },
      { value: 10, completed: 1, note: '完成当时目标', record_version: 8, target_at_checkin: null })
  } finally { db.close() }
})
