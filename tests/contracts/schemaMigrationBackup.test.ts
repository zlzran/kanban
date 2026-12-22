import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { ensureSchema } from '../../src/main/storage/schema'
import { openExistingYishanKanbanDatabase } from '../../src/main/storage/connection'
import { CURRENT_SCHEMA_VERSION, readSchemaVersion } from '../../src/main/storage/migrations/runner'

test('opening an unversioned existing workspace creates one recoverable migration snapshot', () => {
  const directory = mkdtempSync(join(tmpdir(), 'yishankanban-schema-backup-'))
  const databasePath = join(directory, 'data.sqlite')
  try {
    const legacy = new DatabaseSync(databasePath)
    ensureSchema(legacy)
    legacy.close()

    const opened = openExistingYishanKanbanDatabase(databasePath)
    assert.equal(readSchemaVersion(opened), CURRENT_SCHEMA_VERSION)
    opened.close()

    const backupDirectory = join(directory, '.yishankanban-backups')
    const backups = readdirSync(backupDirectory).filter((name) => name.endsWith('.sqlite'))
    assert.equal(backups.length, 1)
    const snapshot = new DatabaseSync(join(backupDirectory, backups[0]), { readOnly: true })
    assert.equal(readSchemaVersion(snapshot), 0)
    assert.ok(snapshot.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cards'").get())
    snapshot.close()

    const reopened = openExistingYishanKanbanDatabase(databasePath)
    reopened.close()
    assert.equal(readdirSync(backupDirectory).filter((name) => name.endsWith('.sqlite')).length, 1)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
