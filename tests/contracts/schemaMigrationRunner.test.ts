import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { ensureSchema } from '../../src/main/storage/schema'
import { applyVersionedMigration, CURRENT_SCHEMA_VERSION, migrateSchema, readSchemaVersion, WorkspaceSchemaTooNewError } from '../../src/main/storage/migrations/runner'

test('an unversioned workspace is normalized and recorded as the v1 baseline once', () => {
  const database = new DatabaseSync(':memory:')
  try {
    const first = migrateSchema(database, ensureSchema)
    assert.deepEqual(first, { fromVersion: 0, toVersion: CURRENT_SCHEMA_VERSION, appliedVersions: [1, 2], legacyBaselineApplied: true })
    assert.equal(readSchemaVersion(database), CURRENT_SCHEMA_VERSION)
    assert.deepEqual((database.prepare('SELECT version,name FROM schema_migrations ORDER BY version').all() as unknown as Array<{ version: number; name: string }>)
      .map((row) => ({ ...row })), [
      { version: 1, name: 'legacy_baseline' },
      { version: 2, name: 'note_block_metadata' }
    ])

    const second = migrateSchema(database, () => { throw new Error('baseline must not run twice') })
    assert.deepEqual(second, { fromVersion: 2, toVersion: 2, appliedVersions: [], legacyBaselineApplied: false })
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
