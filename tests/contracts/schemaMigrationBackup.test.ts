import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { ensureSchema } from '../../src/main/storage/schema'
import { patchCard } from '../../src/main/storage/writer'
import { saveCardReminderSettings } from '../../src/main/storage/reminders'
import { openExistingYishanKanbanDatabase, setDatabase } from '../../src/main/storage/connection'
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

test('opening a versioned v2 workspace repairs both schedule edits and fixed reminders once', () => {
  const directory = mkdtempSync(join(tmpdir(), 'reminders-v2-'))
  const file = join(directory, 'data.sqlite')
  try {
    const old = new DatabaseSync(file)
    ensureSchema(old)
    old.exec(`INSERT OR REPLACE INTO metadata(key,value) VALUES('schema_version','2');
      INSERT INTO boards(id,title,color,sort,created_at,updated_at) VALUES('b','B','',0,'a','a');
      INSERT INTO cards(id,board_id,title,created_at,updated_at) VALUES('c','b','task','a','a');
      DROP TABLE reminders;
      DROP TABLE reminder_activity;
      CREATE TABLE reminders(id TEXT PRIMARY KEY,card_id TEXT,anchor TEXT CHECK(anchor IN ('start','due')),
        offset_minutes INTEGER,trigger_at TEXT,status TEXT,delivered_at TEXT,created_at TEXT,updated_at TEXT);
      CREATE TABLE reminder_activity(id TEXT PRIMARY KEY,reminder_id TEXT,card_id TEXT,project_id TEXT,title TEXT,
        anchor TEXT CHECK(anchor IN ('start','due')),scheduled_at TEXT,occurred_at TEXT,kind TEXT,read_at TEXT);
      INSERT INTO reminder_activity VALUES('history','past','c',NULL,'task','start','a','a','delivered',NULL);`)
    old.close()
    const db = openExistingYishanKanbanDatabase(file)
    setDatabase(db)
    try {
      assert.equal(patchCard('c', { availableAt: '2099-01-01T08:00' }, undefined).status, 'applied')
      saveCardReminderSettings('c', [{ anchor: 'start', offsetMinutes: 5 },
        { anchor: 'at', offsetMinutes: 0, at: '2099-01-01T09:00:00.000Z' }])
    } finally { setDatabase(null); db.close() }
    const reopened = openExistingYishanKanbanDatabase(file)
    try {
      assert.equal(reopened.prepare("SELECT count(*) AS n FROM reminders WHERE status='pending'").get()?.n, 2)
      assert.ok(reopened.prepare("SELECT 1 FROM reminder_activity WHERE id='history'").get())
      assert.equal(readSchemaVersion(reopened), CURRENT_SCHEMA_VERSION)
      const backups = join(directory, '.yishankanban-backups')
      const files = readdirSync(backups)
      assert.equal(files.length, 1)
      const before = new DatabaseSync(join(backups, files[0]), { readOnly: true })
      try { assert.equal(readSchemaVersion(before), 2) } finally { before.close() }
    } finally { reopened.close() }
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
