import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { ensureSchema } from '../../src/main/storage/schema'

test('pre-rename inboxes merge into the fixed inboxes without losing references', () => {
  const db = new DatabaseSync(':memory:')
  ensureSchema(db)
  const now = '2026-10-16T00:00:00.000Z'
  db.prepare(`INSERT INTO projects(id,title,color,sort,created_at,updated_at)
    VALUES('p','Project','',0,?,?)`).run(now, now)

  // Materialize the fixed project inbox after adding the project, just as a
  // subsequent app start would, then add rows produced by the old build.
  ensureSchema(db)
  const insertBoard = db.prepare(`INSERT INTO boards
    (id,project_id,title,color,sort,created_at,updated_at) VALUES(?,?,?,?,0,?,?)`)
  insertBoard.run('__cardex_inbox__', '', '__CARDEX_INBOX__', '#aaa', now, now)
  insertBoard.run('__cardex_project_inbox__:p', 'p', '__CARDEX_INBOX__', '#aaa', now, now)
  const insertCard = db.prepare(`INSERT INTO cards(id,board_id,title,created_at,updated_at)
    VALUES(?,?,?,?,?)`)
  insertCard.run('system-card', '__cardex_inbox__', 'System card', now, now)
  insertCard.run('project-card', '__cardex_project_inbox__:p', 'Project card', now, now)
  db.prepare(`INSERT INTO kernel_events
    (event_id,entity_type,entity_id,operation,project_id,kanban_id,occurred_at)
    VALUES('event-system','card','system-card','update',NULL,'__cardex_inbox__',?)`).run(now)
  db.prepare(`INSERT INTO kernel_events
    (event_id,entity_type,entity_id,operation,project_id,kanban_id,occurred_at)
    VALUES('event-project','card','project-card','update','p','__cardex_project_inbox__:p',?)`).run(now)
  db.prepare(`INSERT INTO focus_records
    (id,target_type,target_id,project_id,completed_at,minutes,pomodoros)
    VALUES('focus-system','board','__cardex_inbox__',NULL,?,10,0.5)`).run(now)
  db.prepare(`INSERT INTO focus_records
    (id,target_type,target_id,project_id,completed_at,minutes,pomodoros)
    VALUES('focus-project','board','__cardex_project_inbox__:p','p',?,10,0.5)`).run(now)

  ensureSchema(db)

  const cardLocations = db.prepare('SELECT id,board_id FROM cards ORDER BY id').all().map((row) => ({ ...row }))
  assert.deepEqual(cardLocations, [
    { id: 'project-card', board_id: '__yishankanban_project_inbox__:p' },
    { id: 'system-card', board_id: '__yishankanban_inbox__' }
  ])
  const eventLocations = db.prepare('SELECT event_id,kanban_id FROM kernel_events ORDER BY event_id').all().map((row) => ({ ...row }))
  assert.deepEqual(eventLocations, [
    { event_id: 'event-project', kanban_id: '__yishankanban_project_inbox__:p' },
    { event_id: 'event-system', kanban_id: '__yishankanban_inbox__' }
  ])
  const focusLocations = db.prepare('SELECT id,target_id FROM focus_records ORDER BY id').all().map((row) => ({ ...row }))
  assert.deepEqual(focusLocations, [
    { id: 'focus-project', target_id: '__yishankanban_project_inbox__:p' },
    { id: 'focus-system', target_id: '__yishankanban_inbox__' }
  ])
  assert.equal((db.prepare(`SELECT COUNT(*) count FROM boards
    WHERE id='__yishankanban_inbox__' OR id='__yishankanban_project_inbox__:p'`).get() as { count: number }).count, 2)
  assert.equal((db.prepare(`SELECT COUNT(*) count FROM boards
    WHERE id='__cardex_inbox__' OR id GLOB '__cardex_project_inbox__:*'`).get() as { count: number }).count, 0)

  // The migration must remain safe on every later startup.
  ensureSchema(db)
  assert.equal((db.prepare('SELECT COUNT(*) count FROM cards').get() as { count: number }).count, 2)
  db.close()
})
