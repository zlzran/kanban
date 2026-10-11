import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { ensureSchema } from '../../src/main/storage/schema'

test('legacy cross-type parents become root cards plus semantic relations without changing valid hierarchy', () => {
  const db = new DatabaseSync(':memory:')
  ensureSchema(db)
  const now = '2026-10-09T00:00:00.000Z'
  db.prepare(`INSERT INTO projects(id,title,color,sort,created_at,updated_at) VALUES('p','P','',0,?,?)`).run(now, now)
  db.prepare(`INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at) VALUES('b','p','B','',0,?,?)`).run(now, now)
  const insert = db.prepare(`INSERT INTO cards
    (id,board_id,parent_id,title,kind,card_type,repeat_enabled,repeat_instance,generated_by_rule_id,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
  insert.run('task-parent', 'b', null, 'Task', 'task', 'task', 0, 0, null, now, now)
  insert.run('note-child', 'b', 'task-parent', 'Note', 'note', 'note', 0, 0, null, now, now)
  insert.run('note-parent', 'b', null, 'Note parent', 'note', 'note', 0, 0, null, now, now)
  insert.run('task-child', 'b', 'note-parent', 'Task child', 'task', 'task', 0, 0, null, now, now)
  insert.run('directory', 'b', null, 'Directory', 'task', 'directory', 0, 0, null, now, now)
  insert.run('valid-note', 'b', 'directory', 'Valid note', 'note', 'note', 0, 0, null, now, now)
  insert.run('rule', 'b', 'directory', 'Rule', 'task', 'recurrence_rule', 1, 0, null, now, now)
  insert.run('instance', 'b', 'rule', 'Instance', 'task', 'task', 0, 1, 'rule', now, now)
  insert.run('manual-under-rule', 'b', 'rule', 'Manual', 'task', 'task', 0, 0, null, now, now)
  db.prepare("UPDATE metadata SET value='2' WHERE key='compatibility_repair_version'").run()

  ensureSchema(db)

  const parentOf = (id: string): string | null => (db.prepare('SELECT parent_id FROM cards WHERE id=?').get(id) as { parent_id: string | null }).parent_id
  assert.equal(parentOf('note-child'), null)
  assert.equal(parentOf('task-child'), null)
  assert.equal(parentOf('valid-note'), 'directory')
  assert.equal(parentOf('rule'), 'directory')
  assert.equal(parentOf('instance'), 'rule')
  assert.equal(parentOf('manual-under-rule'), null)
  const relations = db.prepare(`SELECT source_card_id,target_id,relation_kind FROM card_relations
    WHERE deleted_at IS NULL ORDER BY source_card_id`).all().map((row) => ({ ...row }))
  assert.deepEqual(relations, [
    { source_card_id: 'task-child', target_id: 'note-parent', relation_kind: 'supporting_note' },
    { source_card_id: 'task-parent', target_id: 'note-child', relation_kind: 'supporting_note' }
  ])
  ensureSchema(db)
  assert.equal((db.prepare('SELECT COUNT(*) count FROM card_relations').get() as { count: number }).count, 2)
  db.close()
})
