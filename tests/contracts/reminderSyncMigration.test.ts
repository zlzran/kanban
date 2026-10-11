import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { ensureSchema } from '../../src/main/storage/schema'
import { seedNextSyncBaselinePage } from '../../src/main/storage/syncBaseline'

test('legacy reminder settings invalidate a completed baseline and enter reminder sync phase', () => {
  const db = new DatabaseSync(':memory:')
  ensureSchema(db)
  const now = '2026-10-11T00:00:00.000Z'
  db.prepare(`INSERT INTO projects(id,title,color,sort,created_at,updated_at) VALUES('p','P','',0,?,?)`).run(now, now)
  db.prepare(`INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at) VALUES('b','p','B','',0,?,?)`).run(now, now)
  db.prepare(`INSERT INTO cards(id,board_id,title,available_at,due_at,created_at,updated_at)
    VALUES('c','b','Card','2099-01-01T08:00:00Z','2099-01-01T09:00:00Z',?,?)`).run(now, now)
  db.exec('DROP TABLE card_reminder_settings')
  db.prepare(`INSERT INTO reminders(id,card_id,anchor,offset_minutes,trigger_at,status,created_at,updated_at)
    VALUES('r','c','start',10,'2099-01-01T07:50:00Z','pending',?,?)`).run(now, now)
  db.prepare(`INSERT INTO metadata(key,value) VALUES('sync_baseline_cursor','old'),('sync_baseline_complete','old')`).run()

  ensureSchema(db)

  const staleBaseline = db.prepare("SELECT COUNT(*) count FROM metadata WHERE key IN ('sync_baseline_cursor','sync_baseline_complete')")
    .get() as { count: number }
  assert.equal(staleBaseline.count, 0)
  const migrated = db.prepare('SELECT specs_json FROM card_reminder_settings WHERE card_id=?').get('c') as { specs_json: string }
  assert.deepEqual(JSON.parse(migrated.specs_json), [{ anchor: 'start', offsetMinutes: 10 }])
  for (let page = 0; page < 20 && seedNextSyncBaselinePage(db, 20); page += 1) { /* bounded baseline */ }
  const operation = db.prepare(`SELECT entity_type,payload_json FROM sync_outbox
    WHERE entity_type='reminder_settings' AND entity_id='c'`).get() as { entity_type: string; payload_json: string }
  assert.equal(operation.entity_type, 'reminder_settings')
  assert.deepEqual(JSON.parse(operation.payload_json).specs, [{ anchor: 'start', offsetMinutes: 10 }])
  db.close()
})
