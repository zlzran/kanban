import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { applyStagedRemoteChanges } from '../../src/main/storage/remoteSyncApply'
import { ensureSchema } from '../../src/main/storage/schema'

test('legacy global focus card patches are consumed instead of retried forever', () => {
  const database = new DatabaseSync(join(mkdtempSync(join(tmpdir(), 'yishankanban-global-focus-sync-')), 'workspace.sqlite'))
  ensureSchema(database)
  const now = '2026-10-14T12:00:00.000Z'
  database.prepare(`INSERT INTO sync_inbox
    (change_id,revision,entity_type,entity_id,operation,payload_json,device_id,changed_at,applied_at)
    VALUES('legacy-global-focus',1,'card','__global_focus__','patch',?,'legacy-client',?,NULL)`)
    .run(JSON.stringify({ focusMinutesDelta: 3.2, pomodoroCountDelta: 0, updatedAt: now }), now)

  const result = applyStagedRemoteChanges(database, 10)
  const row = database.prepare(`SELECT applied_at,apply_error FROM sync_inbox
    WHERE change_id='legacy-global-focus'`).get() as { applied_at: string | null; apply_error: string | null }
  assert.equal(result.applied, 1)
  assert.equal(result.remaining, false)
  assert.ok(row.applied_at)
  assert.equal(row.apply_error, 'ignored_legacy_global_focus_patch')
  assert.equal((database.prepare(`SELECT COUNT(*) AS count FROM cards WHERE id='__global_focus__'`).get() as { count: number }).count, 0)
  database.close()
})

test('remote legacy task-note parent is detached and converted to a syncable relation', () => {
  const database = new DatabaseSync(join(mkdtempSync(join(tmpdir(), 'yishankanban-remote-hierarchy-')), 'workspace.sqlite'))
  ensureSchema(database)
  const now = '2026-10-08T00:00:00.000Z'
  database.prepare(`INSERT INTO projects(id,title,color,sort,created_at,updated_at)
    VALUES('project-1','Project','',0,?,?)`).run(now, now)
  database.prepare(`INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at)
    VALUES('board-1','project-1','Kanban','',0,?,?)`).run(now, now)
  const insert = database.prepare(`INSERT INTO cards
    (id,board_id,parent_id,title,kind,card_type,content_mode,status,execution_status,lifecycle_status,
      repeat_enabled,repeat_instance,is_directory,sort,created_at,updated_at)
    VALUES(?,?,NULL,?,?,?,?,?,?,?,0,0,0,?,?,?)`)
  insert.run('task-1', 'board-1', 'Task', 'task', 'task', 'standard', 'in_progress', 'in_progress', 'normal', 0, now, now)
  insert.run('note-1', 'board-1', 'Note', 'note', 'note', 'note', 'in_progress', 'in_progress', 'normal', 1, now, now)
  database.prepare(`INSERT INTO sync_inbox
    (change_id,revision,entity_type,entity_id,operation,payload_json,device_id,changed_at,applied_at)
    VALUES('change-1',2,'card','note-1','patch',?,'legacy-client',?,NULL)`)
    .run(JSON.stringify({ parentId: 'task-1', updatedAt: now }), now)

  const result = applyStagedRemoteChanges(database, 10)
  assert.equal(result.applied, 1)
  assert.equal(result.conflicts, 0)
  assert.equal((database.prepare(`SELECT parent_id FROM cards WHERE id='note-1'`).get() as { parent_id: string | null }).parent_id, null)
  assert.deepEqual({ ...database.prepare(`SELECT source_card_id,target_id,relation_kind FROM card_relations
    WHERE source_card_id='task-1' AND target_id='note-1'`).get() }, {
    source_card_id: 'task-1', target_id: 'note-1', relation_kind: 'supporting_note'
  })
  assert.equal((database.prepare(`SELECT COUNT(*) AS count FROM sync_outbox
    WHERE entity_type='card_relation'`).get() as { count: number }).count, 1)
  database.close()
})

test('remote hierarchy changes that create a cycle become explicit conflicts', () => {
  const database = new DatabaseSync(join(mkdtempSync(join(tmpdir(), 'yishankanban-remote-cycle-')), 'workspace.sqlite'))
  ensureSchema(database)
  const now = '2026-10-08T00:00:00.000Z'
  database.prepare(`INSERT INTO projects(id,title,color,sort,created_at,updated_at)
    VALUES('project-1','Project','',0,?,?)`).run(now, now)
  database.prepare(`INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at)
    VALUES('board-1','project-1','Kanban','',0,?,?)`).run(now, now)
  const insert = database.prepare(`INSERT INTO cards
    (id,board_id,parent_id,title,kind,card_type,content_mode,status,execution_status,lifecycle_status,
      repeat_enabled,repeat_instance,is_directory,sort,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,0,0,0,?,?,?)`)
  insert.run('task-a', 'board-1', 'task-b', 'A', 'task', 'task', 'standard', 'in_progress', 'in_progress', 'normal', 0, now, now)
  insert.run('task-b', 'board-1', null, 'B', 'task', 'task', 'standard', 'in_progress', 'in_progress', 'normal', 1, now, now)
  database.prepare(`INSERT INTO sync_inbox
    (change_id,revision,entity_type,entity_id,operation,payload_json,device_id,changed_at,applied_at)
    VALUES('change-cycle',2,'card','task-b','patch',?,'other-client',?,NULL)`)
    .run(JSON.stringify({ parentId: 'task-a', updatedAt: now }), now)

  const result = applyStagedRemoteChanges(database, 10)
  assert.equal(result.conflicts, 1)
  assert.equal((database.prepare(`SELECT parent_id FROM cards WHERE id='task-b'`).get() as { parent_id: string | null }).parent_id, null)
  assert.equal((database.prepare(`SELECT COUNT(*) AS count FROM sync_conflicts WHERE resolved_at IS NULL`).get() as { count: number }).count, 1)
  database.close()
})

test('different relation ids cannot bind one task to two source slots', () => {
  const database = new DatabaseSync(join(mkdtempSync(join(tmpdir(), 'yishankanban-remote-relation-')), 'workspace.sqlite'))
  ensureSchema(database)
  const now = '2026-10-08T00:00:00.000Z'
  database.prepare(`INSERT INTO projects(id,title,color,sort,created_at,updated_at)
    VALUES('project-1','Project','',0,?,?)`).run(now, now)
  database.prepare(`INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at)
    VALUES('board-1','project-1','Kanban','',0,?,?)`).run(now, now)
  const insert = database.prepare(`INSERT INTO cards
    (id,board_id,title,kind,card_type,content_mode,status,execution_status,lifecycle_status,
      repeat_enabled,repeat_instance,is_directory,sort,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,0,0,0,?,?,?)`)
  insert.run('task-1', 'board-1', 'Task', 'task', 'task', 'standard', 'in_progress', 'in_progress', 'normal', 0, now, now)
  insert.run('note-1', 'board-1', 'Note 1', 'note', 'note', 'note', 'in_progress', 'in_progress', 'normal', 1, now, now)
  insert.run('note-2', 'board-1', 'Note 2', 'note', 'note', 'note', 'in_progress', 'in_progress', 'normal', 2, now, now)
  database.prepare(`INSERT INTO card_relations
    (id,source_card_id,target_type,target_id,relation_kind,deleted_at,created_at,updated_at)
    VALUES('binding-1','task-1','card','note-1','task_binding',NULL,?,?)`).run(now, now)
  database.prepare(`INSERT INTO sync_inbox
    (change_id,revision,entity_type,entity_id,operation,payload_json,device_id,changed_at,applied_at)
    VALUES('change-binding',2,'card_relation','binding-2','upsert',?,'other-client',?,NULL)`)
    .run(JSON.stringify({ sourceCardId: 'task-1', targetType: 'card', targetId: 'note-2',
      relationKind: 'task_binding', deletedAt: null, createdAt: now, updatedAt: now }), now)

  const result = applyStagedRemoteChanges(database, 10)
  assert.equal(result.conflicts, 1)
  assert.equal((database.prepare(`SELECT COUNT(*) AS count FROM card_relations WHERE source_card_id='task-1' AND deleted_at IS NULL`).get() as { count: number }).count, 1)
  database.close()
})

test('an acknowledged local field still conflicts with a stale remote edit while other fields merge', () => {
  const database = new DatabaseSync(join(mkdtempSync(join(tmpdir(), 'yishankanban-field-clock-')), 'workspace.sqlite'))
  ensureSchema(database)
  const now = '2026-10-08T00:00:00.000Z'
  database.prepare(`INSERT INTO projects(id,title,color,sort,created_at,updated_at)
    VALUES('project-1','Project','',0,?,?)`).run(now, now)
  database.prepare(`INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at)
    VALUES('board-1','project-1','Kanban','',0,?,?)`).run(now, now)
  database.prepare(`INSERT INTO cards
    (id,board_id,title,content,kind,card_type,content_mode,status,execution_status,lifecycle_status,
      repeat_enabled,repeat_instance,is_directory,sort,created_at,updated_at,sync_revision)
    VALUES('task-1','board-1','Local title','Local content','task','task','standard','in_progress','in_progress','normal',0,0,0,0,?,?,100)`)
    .run(now, now)
  database.prepare(`INSERT INTO sync_field_revisions(entity_type,entity_id,field_path,revision,device_id)
    VALUES('card','task-1','title',100,'local-client')`).run()
  database.prepare(`INSERT INTO sync_inbox
    (change_id,revision,entity_type,entity_id,operation,payload_json,device_id,changed_at,base_revision,entity_version,applied_at)
    VALUES('change-stale',101,'card','task-1','patch',?,'other-client',?,0,2,NULL)`)
    .run(JSON.stringify({ title: 'Remote title', content: 'Remote content', updatedAt: now }), now)

  const result = applyStagedRemoteChanges(database, 10)
  const card = database.prepare(`SELECT title,content FROM cards WHERE id='task-1'`).get() as { title: string; content: string }
  assert.equal(result.conflicts, 1)
  assert.equal(card.title, 'Local title')
  assert.equal(card.content, 'Remote content')
  database.close()
})
