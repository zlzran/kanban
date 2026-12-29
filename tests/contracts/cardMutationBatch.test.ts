import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { setDatabase } from '../../src/main/storage/connection'
import { ensureSchema } from '../../src/main/storage/schema'
import { migrateSchema } from '../../src/main/storage/migrations/runner'
import { applyCardMutationBatch, applyWorkspaceMutationBatch, createCards, loadRecentNoteReferences, patchCard, saveNoteBlockDocument, saveRecentNoteReferences } from '../../src/main/storage/writer'
import { searchNoteReferenceTargets } from '../reference/referenceSearch'
import { cardFixture } from './cardFixture'
import { prepareBootstrapCopy } from '../../src/main/storage/sharedPreferences'
import { loadSyncEntityRows } from '../../src/main/storage/syncBaseline'
import { applyStagedRemoteChanges } from '../../src/main/storage/remoteSyncApply'
import { patchAppSetting } from '../../src/main/storage/writer'

function batchDatabase(): DatabaseSync {
  const database = new DatabaseSync(':memory:')
  ensureSchema(database)
  const now = '2026-01-01T00:00:00.000Z'
  database.prepare(`INSERT INTO projects(id,title,color,sort,created_at,updated_at)
    VALUES('project','Project','',0,?,?)`).run(now, now)
  database.prepare(`INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at)
    VALUES('kanban-1','project','Kanban','',0,?,?)`).run(now, now)
  database.prepare(`INSERT INTO cards(id,board_id,title,created_at,updated_at)
    VALUES('card-1','kanban-1','Original',?,?)`).run(now, now)
  setDatabase(database)
  return database
}

test('card creation derives SQLite and sync mirrors from the authoritative type', () => {
  const database = batchDatabase()
  try {
    createCards([cardFixture({ id: 'typed-note', boardId: 'kanban-1', cardType: 'note',
      kind: 'task', contentMode: 'standard', repeatEnabled: true, isDirectory: true, content: '' })])
    const row = database.prepare(`SELECT kind,content_mode,repeat_enabled,is_directory FROM cards
      JOIN note_documents ON note_id=cards.id WHERE cards.id='typed-note'`).get()
    assert.deepEqual({ ...row }, { kind: 'note', content_mode: 'note', repeat_enabled: 0, is_directory: 0 })
    const envelope = database.prepare("SELECT payload_json FROM sync_outbox WHERE entity_type='card' AND entity_id='typed-note'").get()
    const payload = JSON.parse(String(envelope?.payload_json))
    assert.deepEqual([payload.kind, payload.contentMode, payload.repeatEnabled, payload.isDirectory], ['note', 'note', false, false])
  } finally { setDatabase(null); database.close() }
})

test('failed remote writes roll back only the rejected entity', () => {
  const db = batchDatabase()
  try {
    db.exec(`CREATE TRIGGER fail_remote AFTER UPDATE OF title ON cards BEGIN SELECT RAISE(FAIL, 'fixture'); END;
      INSERT INTO sync_inbox(change_id,revision,entity_type,entity_id,operation,payload_json,changed_at)
      VALUES('bad',1,'card','card-1','patch','{"title":"Partial"}',datetime('now')),
            ('good',2,'app_state','schedule_settings','patch','{"patch":{"hour":9}}',datetime('now'))`)
    const result = applyStagedRemoteChanges(db, 10)
    assert.equal(result.conflicts, 1)
    assert.equal(result.applied, 1)
    assert.equal(db.prepare("SELECT title FROM cards WHERE id='card-1'").get()?.title, 'Original')
    assert.ok(db.prepare("SELECT 1 FROM app_state WHERE key='schedule_settings'").get())
  } finally { setDatabase(null); db.close() }
})

test('device preferences stay local through patch, pull, baseline and bootstrap', () => {
  const db = batchDatabase()
  try {
    patchAppSetting('shortcuts', { open: 'cmd+k' })
    patchAppSetting('schedule_settings', { defaultStartTime: '09:00' })
    assert.deepEqual(db.prepare("SELECT entity_id FROM sync_outbox WHERE entity_type='app_state'").all()
      .map(row => row.entity_id), ['schedule_settings'])
    db.exec(`INSERT INTO sync_inbox(change_id,revision,entity_type,entity_id,operation,payload_json,changed_at)
      VALUES('remote',1,'app_state','shortcuts','patch','{"patch":{"open":"other"}}',datetime('now'))`)
    applyStagedRemoteChanges(db, 10)
    assert.equal(db.prepare("SELECT value_json FROM app_state WHERE key='shortcuts'").get()?.value_json, '{"open":"cmd+k"}')
    const page = loadSyncEntityRows(db, { phase: 'app_state', lastId: '' })
    assert.deepEqual(page.rows.map(r => r.entityId), ['schedule_settings'])
    db.exec(`CREATE TABLE local_search_changes(seq INTEGER PRIMARY KEY,id TEXT);
      CREATE TRIGGER local_search_v1_notes_UPDATE AFTER UPDATE ON boards BEGIN DELETE FROM local_search_changes; END;
      CREATE TABLE local_stats_revision(board TEXT, rev INTEGER);
      CREATE TABLE local_stats_chunks(board TEXT, part INTEGER, rev INTEGER);
      CREATE TRIGGER local_stats_v2_boards_UPDATE AFTER UPDATE ON boards BEGIN DELETE FROM local_stats_revision; END;`)
    prepareBootstrapCopy(db)
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name GLOB 'local_search_*'").get(), undefined)
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name GLOB 'local_stats_*'").get(), undefined)
    assert.deepEqual(db.prepare('SELECT key FROM app_state').all().map(row => row.key), ['schedule_settings'])
    assert.equal(db.prepare('SELECT 1 FROM sync_outbox').get(), undefined)
  } finally { setDatabase(null); db.close() }
})

test('recent note references persist as a bounded workspace app-state record', () => {
  const database = batchDatabase()
  try {
    assert.equal(saveRecentNoteReferences([
      { targetType: 'note_block', targetId: 'block-1', noteId: 'note-1', title: 'Block', preview: 'Preview', path: 'Project / Note' },
      { targetType: 'note_block', targetId: 'block-1', noteId: 'note-1', title: 'Duplicate', preview: '' },
      ...Array.from({ length: 12 }, (_, index) => ({ targetType: 'card' as const, targetId: `card-${index}`, noteId: null,
        title: `Card ${index}`, preview: '' }))
    ]), true)
    const loaded = loadRecentNoteReferences()
    assert.equal(loaded.length, 8)
    assert.deepEqual(loaded[0], {
      targetType: 'note_block', targetId: 'block-1', noteId: 'note-1', title: 'Block', preview: 'Preview', path: 'Project / Note'
    })
    assert.equal((database.prepare("SELECT COUNT(*) AS count FROM app_state WHERE key='note_recent_references'").get() as { count: number }).count, 1)
  } finally {
    setDatabase(null)
    database.close()
  }
})

test('undo cannot purge a container or parent with unobserved descendants', () => {
  const db = batchDatabase()
  try {
    createCards([cardFixture({ id: 'later', boardId: 'kanban-1', parentId: 'card-1' })])
    const batch = { historyBoardIds: ['kanban-1'], cards: { patches: [], creates: [] } }
    assert.throws(() => applyWorkspaceMutationBatch({ ...batch, cards: { ...batch.cards, deletes: ['card-1'] } }), /HISTORY_CONFLICT/)
    for (const [type, id] of [['project', 'project'], ['board', 'kanban-1']]) {
      assert.throws(() => applyWorkspaceMutationBatch({ ...batch, permanentDeletes: [{ type, id }] }), /HISTORY_CONFLICT/)
    }
    assert.equal(db.prepare('SELECT count(*) AS n FROM cards').get()?.n, 2)
  } finally { setDatabase(null); db.close() }
})

test('a failed card mutation batch rolls back every earlier patch', () => {
  const database = batchDatabase()
  try {
    assert.throws(() => applyCardMutationBatch({
      patches: [{ cardId: 'card-1', patch: { title: 'Must roll back' }, expectedVersion: 1 }],
      creates: [cardFixture({ id: 'card-1', title: 'Duplicate' })]
    }))
    assert.equal(database.prepare("SELECT title FROM cards WHERE id='card-1'").get()?.title, 'Original')
  } finally {
    setDatabase(null)
    database.close()
  }
})

test('a card mutation batch commits parent changes and new children together', () => {
  const database = batchDatabase()
  try {
    const result = applyCardMutationBatch({
      patches: [{ cardId: 'card-1', patch: { title: 'Updated' }, expectedVersion: 1 }],
      creates: [cardFixture({ id: 'child', parentId: 'card-1', title: 'Child' })]
    })
    assert.deepEqual(result.cards.map((card) => card.id), ['card-1', 'child'])
    assert.equal(database.prepare("SELECT title FROM cards WHERE id='card-1'").get()?.title, 'Updated')
    assert.equal(database.prepare("SELECT parent_id FROM cards WHERE id='child'").get()?.parent_id, 'card-1')
  } finally {
    setDatabase(null)
    database.close()
  }
})

test('a stale expected card version rejects the whole mutation batch', () => {
  const database = batchDatabase()
  try {
    assert.throws(() => applyCardMutationBatch({
      patches: [{ cardId: 'card-1', patch: { title: 'Stale' }, expectedVersion: 99 }],
      creates: [cardFixture({ id: 'must-not-exist', title: 'Must roll back' })]
    }), /CARD_VERSION_CONFLICT/)
    assert.equal(database.prepare("SELECT title FROM cards WHERE id='card-1'").get()?.title, 'Original')
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM cards WHERE id='must-not-exist'").get()?.count, 0)
  } finally {
    setDatabase(null)
    database.close()
  }
})

for (const mode of ['normal', 'missing', 'deleted', 'conflict', 'failure', 'detach', 'stale', 'manual'] as const) {
  test('atomic note todo removal: ' + mode, () => {
    const db = batchDatabase()
    try {
      const note = cardFixture({ id: 'n', kind: 'note', cardType: 'note', contentMode: 'note' })
      const task = cardFixture({ id: 't', sourceNoteId: 'n', sourceNoteBlockId: 'b' })
      createCards(mode === 'manual' ? [note, cardFixture({ id: 't' })] : [note])
      saveNoteBlockDocument('n', {
        document: { version: 1, documentId: 'n', blocks: [{ id: 'b', type: 'task_list_item', props: { boundTaskId: 't', bindingState: mode === 'manual' ? 'manual' : 'active' } }] },
        markdownProjection: 'todo', plainTextProjection: 'todo', expectedRevision: 0, createdBoundTasks: mode === 'manual' ? undefined : [task]
      })
      if (mode === 'missing') db.exec("DELETE FROM cards WHERE id='t'")
      if (mode === 'deleted') db.exec("UPDATE cards SET lifecycle_status='deleted',status='deleted' WHERE id='t'")
      if (mode === 'conflict') db.exec("UPDATE cards SET record_version=2 WHERE id='t'")
      if (mode === 'stale') db.exec("UPDATE cards SET source_note_block_id='other' WHERE id='t'")
      if (mode === 'failure') db.exec(`CREATE TRIGGER reject_delete BEFORE UPDATE OF lifecycle_status ON cards
        WHEN NEW.id='t' BEGIN SELECT RAISE(ABORT,'blocked'); END`)
      const read = () => ['cards','note_documents','note_blocks','entity_references','note_block_sync','sync_outbox']
        .map(table => db.prepare('SELECT * FROM ' + table).all())
      const before = read()
      const remove = () => saveNoteBlockDocument('n', {
        document: { version: 1, documentId: 'n', blocks: [{ id: 'p', type: 'paragraph' }] },
        markdownProjection: '', plainTextProjection: '', expectedRevision: 1,
        removedBoundTasks: mode === 'detach' ? undefined : [{ blockId: 'b', taskId: 't', expectedVersion: 1 }]
      })
      if (mode === 'failure' || mode === 'conflict') {
        assert.throws(remove, mode === 'failure' ? /blocked/ : /BOUND_TASK_CHANGED/)
        assert.deepEqual(read(), before)
      } else {
        const saved = remove()
        assert.equal(saved.revision, 2)
        assert.equal(saved.deletedBoundTasks?.length || 0, mode === 'normal' ? 1 : 0)
        assert.equal(db.prepare("SELECT lifecycle_status FROM cards WHERE id='t'").get()?.lifecycle_status,
          mode === 'missing' ? undefined : mode === 'normal' || mode === 'deleted' ? 'deleted' : 'normal')
      }
    } finally { setDatabase(null); db.close() }
  })
}

test('a generated note task and its stable block binding commit in one transaction', () => {
  const database = batchDatabase()
  try {
    const note = cardFixture({ id: 'note-1', boardId: 'kanban-1', kind: 'note', cardType: 'note', contentMode: 'note' })
    createCards([note])
    const task = cardFixture({
      id: 'task-from-note', boardId: 'kanban-1', sourceNoteId: note.id, sourceNoteBlockId: 'todo-1'
    })
    saveNoteBlockDocument(note.id, {
      document: { version: 1, documentId: note.id, blocks: [{
        id: 'list-1', type: 'task_list', children: [{
          id: 'todo-1', type: 'task_list_item', props: { checked: false, boundTaskId: task.id },
          children: [{ id: 'todo-text', type: 'paragraph', text: 'Atomic task' }]
        }]
      }] },
      markdownProjection: '- [ ] Atomic task',
      plainTextProjection: 'Atomic task',
      expectedRevision: 0,
      createdBoundTasks: [task]
    })
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM cards WHERE id='task-from-note'").get()?.count, 1)
    assert.equal(database.prepare(`SELECT COUNT(*) AS count FROM entity_references
      WHERE source_id='todo-1' AND target_id='task-from-note' AND reference_kind='task_binding'`).get()?.count, 1)
  } finally {
    setDatabase(null)
    database.close()
  }
})

test('a note document save returns the owning card version used by the next field patch', () => {
  const database = batchDatabase()
  try {
    const note = cardFixture({ id: 'note-version', boardId: 'kanban-1', kind: 'note', cardType: 'note', contentMode: 'note' })
    createCards([note])
    const saved = saveNoteBlockDocument(note.id, {
      document: { version: 1, documentId: note.id, blocks: [{ id: 'paragraph', type: 'paragraph' }] },
      markdownProjection: 'Updated projection', plainTextProjection: 'Updated projection', expectedRevision: 0
    })

    assert.ok(saved.note)
    assert.equal('card' in saved, false)
    assert.equal('dueAt' in saved.note, false)
    assert.equal('repeatEnabled' in saved.note, false)
    assert.equal(saved.note.metadataVersion, database.prepare("SELECT record_version FROM cards WHERE id='note-version'").get()?.record_version)
    const patched = patchCard(note.id, { title: 'Updated title' }, saved.note.metadataVersion)
    assert.equal(patched.status, 'applied')
    assert.equal(patched.card.title, 'Updated title')
  } finally {
    setDatabase(null)
    database.close()
  }
})

test('v1 notes without block properties retain their content and can save the next list edit', () => {
  const database = batchDatabase()
  try {
    const note = cardFixture({ id: 'legacy-note', kind: 'note', cardType: 'note', contentMode: 'note' })
    createCards([note])
    const input = {
      document: { version: 1 as const, documentId: note.id, blocks: [{
        id: 'list', type: 'bullet_list' as const, children: [{
          id: 'item', type: 'list_item' as const, children: [{
            id: 'p', type: 'paragraph' as const, content: [{ type: 'text' as const, text: '原文' }]
          }]
        }]
      }] },
      markdownProjection: '- 原文', plainTextProjection: '原文', expectedRevision: 0
    }
    const first = saveNoteBlockDocument(note.id, input)
    database.exec(`
      DROP TRIGGER trg_note_blocks_fts_insert;
      DROP TRIGGER trg_note_blocks_fts_update;
      ALTER TABLE note_blocks DROP COLUMN block_name;
      ALTER TABLE note_blocks DROP COLUMN aliases_json;
      ALTER TABLE note_blocks DROP COLUMN memo;
      INSERT OR REPLACE INTO metadata(key,value) VALUES('schema_version','1');
    `)
    const read = () => database.prepare('SELECT document_json, revision FROM note_documents WHERE note_id=?').get(note.id)
    const before = read()
    const edit = { ...input, expectedRevision: first.revision }
    assert.throws(() => saveNoteBlockDocument(note.id, edit), /no column named block_name/)
    assert.deepEqual(migrateSchema(database, ensureSchema).appliedVersions, [2, 3, 4, 5, 6])
    assert.deepEqual(read(), before)
    const saved = saveNoteBlockDocument(note.id, { ...edit, document: {
      ...edit.document, blocks: [...edit.document.blocks, { id: 'more', type: 'paragraph', metadata: { name: '新增属性' } }]
    } })
    assert.equal(saved.revision, first.revision + 1)
    assert.ok(database.prepare("SELECT 1 FROM note_blocks_fts WHERE block_id='more' AND text_preview LIKE '%新增属性%'").get())
    assert.deepEqual(migrateSchema(database, ensureSchema).appliedVersions, [])
  } finally {
    setDatabase(null)
    database.close()
  }
})

test('block metadata is indexed for references without replacing the block text preview', () => {
  const database = batchDatabase()
  try {
    const note = cardFixture({ id: 'metadata-note', boardId: 'kanban-1', title: 'Metadata note', kind: 'note', cardType: 'note', contentMode: 'note' })
    createCards([note])
    saveNoteBlockDocument(note.id, {
      document: { version: 1, documentId: note.id, blocks: [{
        id: 'named-block', type: 'paragraph', metadata: { name: '发布检查清单', aliases: ['上线检查'], memo: '每次发布前使用' },
        content: [{ type: 'text', text: '确认数据库备份已经完成' }]
      }] },
      markdownProjection: '确认数据库备份已经完成', plainTextProjection: '确认数据库备份已经完成', expectedRevision: 0
    })

    const row = database.prepare("SELECT block_name, aliases_json, memo, text_preview FROM note_blocks WHERE block_id='named-block'").get()
    assert.equal(row?.block_name, '发布检查清单')
    assert.equal(row?.aliases_json, '["上线检查"]')
    assert.equal(row?.memo, '每次发布前使用')
    assert.equal(row?.text_preview, '确认数据库备份已经完成')
    const result = searchNoteReferenceTargets('上线检查', 10).find((target) => target.targetId === 'named-block')
    assert.equal(result?.title, '发布检查清单')
    assert.equal(result?.preview, '确认数据库备份已经完成')
  } finally {
    setDatabase(null)
    database.close()
  }
})

test('a failed note revision check never leaves its generated task behind', () => {
  const database = batchDatabase()
  try {
    const note = cardFixture({ id: 'note-1', boardId: 'kanban-1', kind: 'note', cardType: 'note', contentMode: 'note' })
    createCards([note])
    const task = cardFixture({
      id: 'rolled-back-task', boardId: 'kanban-1', sourceNoteId: note.id, sourceNoteBlockId: 'todo-1'
    })
    assert.throws(() => saveNoteBlockDocument(note.id, {
      document: { version: 1, documentId: note.id, blocks: [{
        id: 'todo-1', type: 'task_list_item', props: { checked: false, boundTaskId: task.id }
      }] },
      markdownProjection: '- [ ] Atomic task', plainTextProjection: 'Atomic task',
      expectedRevision: 99, createdBoundTasks: [task]
    }))
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM cards WHERE id='rolled-back-task'").get()?.count, 0)
  } finally {
    setDatabase(null)
    database.close()
  }
})

test('position validation rolls back patches and prevents queued deletions', () => {
  const database = batchDatabase()
  try {
    database.prepare(`INSERT INTO cards(id,board_id,title,created_at,updated_at)
      VALUES('delete-me','kanban-1','Delete me','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`).run()
    assert.throws(() => applyCardMutationBatch({
      patches: [{ cardId: 'card-1', patch: { title: 'Must roll back' }, expectedVersion: 1 }],
      creates: [],
      positions: [{ id: 'card-1', boardId: 'kanban-1', parentId: 'missing-parent', sort: 1 }],
      deletes: ['delete-me']
    }))
    assert.equal(database.prepare("SELECT title FROM cards WHERE id='card-1'").get()?.title, 'Original')
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM cards WHERE id='delete-me'").get()?.count, 1)
  } finally {
    setDatabase(null)
    database.close()
  }
})

test('positions and deletions share the successful card mutation commit', () => {
  const database = batchDatabase()
  try {
    database.prepare(`INSERT INTO cards(id,board_id,title,created_at,updated_at)
      VALUES('delete-me','kanban-1','Delete me','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`).run()
    const result = applyCardMutationBatch({
      patches: [],
      creates: [],
      positions: [{ id: 'card-1', boardId: 'kanban-1', parentId: null, sort: 9 }],
      deletes: ['delete-me']
    })
    assert.deepEqual(result.deletedIds, ['delete-me'])
    assert.equal(database.prepare("SELECT sort FROM cards WHERE id='card-1'").get()?.sort, 9)
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM cards WHERE id='delete-me'").get()?.count, 0)
  } finally {
    setDatabase(null)
    database.close()
  }
})

test('project and kanban restoration roll back when a related card mutation fails', () => {
  const database = batchDatabase()
  try {
    const archivedAt = '2026-02-01T00:00:00.000Z'
    database.prepare("UPDATE projects SET archived_at=? WHERE id='project'").run(archivedAt)
    database.prepare("UPDATE boards SET status='archived',status_changed_at=? WHERE id='kanban-1'").run(archivedAt)
    assert.throws(() => applyWorkspaceMutationBatch({
      projectLifecycles: [{ projectId: 'project', archivedAt: null, deletedAt: null }],
      boards: [{ boardId: 'kanban-1', patch: { status: 'active', statusChangedAt: null } }],
      cards: { patches: [], creates: [cardFixture({ id: 'card-1' })] }
    }))
    assert.equal(database.prepare("SELECT archived_at FROM projects WHERE id='project'").get()?.archived_at, archivedAt)
    assert.deepEqual({ ...database.prepare("SELECT status,status_changed_at FROM boards WHERE id='kanban-1'").get()! }, {
      status: 'archived', status_changed_at: archivedAt
    })
  } finally {
    setDatabase(null)
    database.close()
  }
})

test('project, kanban, and tag ordering are one atomic workspace mutation', () => {
  const database = batchDatabase()
  try {
    const now = '2026-01-01T00:00:00.000Z'
    database.prepare(`INSERT INTO tags(id,title,sort,created_at,updated_at)
      VALUES('tag-1','Tag',0,?,?)`).run(now, now)
    assert.throws(() => applyWorkspaceMutationBatch({
      projects: [{ projectId: 'project', patch: { sort: 5 } }],
      boards: [{ boardId: 'kanban-1', patch: { sort: 6 } }],
      tags: [{ tagId: 'tag-1', patch: { sort: 7 } }],
      cards: { patches: [], creates: [cardFixture({ id: 'card-1' })] }
    }))
    assert.equal(database.prepare("SELECT sort FROM projects WHERE id='project'").get()?.sort, 0)
    assert.equal(database.prepare("SELECT sort FROM boards WHERE id='kanban-1'").get()?.sort, 0)
    assert.equal(database.prepare("SELECT sort FROM tags WHERE id='tag-1'").get()?.sort, 0)
  } finally {
    setDatabase(null)
    database.close()
  }
})

test('new kanban, inbox settings, and its first card roll back together', () => {
  const database = batchDatabase()
  try {
    assert.throws(() => applyWorkspaceMutationBatch({
      boardCreates: [{
        id: 'new-kanban', projectId: 'project', title: 'New', titleAutoGenerated: false, color: '', sort: 1,
        status: 'active', statusChangedAt: null, height: null, executionMode: 'parallel', focusMinutes: 0,
        pomodoroCount: 0, filter: { waiting: true, staged: true, in_progress: true, done: false, abandoned: false, deleted: false }
      }],
      appStates: [{ key: 'inbox_settings', patch: { in_progress: true } }],
      cards: { patches: [], creates: [cardFixture({ id: 'card-1', boardId: 'new-kanban' })] }
    }))
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM boards WHERE id='new-kanban'").get()?.count, 0)
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM app_state WHERE key='inbox_settings'").get()?.count, 0)
  } finally {
    setDatabase(null)
    database.close()
  }
})

test('a new project never survives without its fixed project inbox', () => {
  const database = batchDatabase()
  try {
    const now = '2026-03-01T00:00:00.000Z'
    assert.throws(() => applyWorkspaceMutationBatch({
      projectCreates: [{
        id: 'new-project', title: 'New project', titleAutoGenerated: false, color: '', sort: 1,
        focusMinutes: 0, pomodoroCount: 0, createdAt: now, updatedAt: now, deletedAt: null, archivedAt: null
      }],
      boardCreates: [{
        id: 'kanban-1', projectId: 'new-project', title: 'Inbox', titleAutoGenerated: true, color: '', sort: -1,
        status: 'active', statusChangedAt: null, height: null, executionMode: 'parallel', focusMinutes: 0,
        pomodoroCount: 0, filter: { waiting: true, staged: true, in_progress: true, done: false, abandoned: false, deleted: false }
      }],
      cards: { patches: [], creates: [] }
    }))
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM projects WHERE id='new-project'").get()?.count, 0)
  } finally {
    setDatabase(null)
    database.close()
  }
})

test('permanent deletion waits for related app-state cleanup', () => {
  const database = batchDatabase()
  try {
    const now = '2026-01-01T00:00:00.000Z'
    database.prepare(`INSERT INTO tags(id,title,sort,created_at,updated_at,deleted_at)
      VALUES('deleted-tag','Deleted',0,?,?,?)`).run(now, now, now)
    assert.throws(() => applyWorkspaceMutationBatch({
      appStates: [{ key: 'navigation', patch: { lastProjectId: null, lastView: 'invalid-view' } }],
      permanentDeletes: [{ type: 'tag', id: 'deleted-tag' }],
      cards: { patches: [], creates: [] }
    }))
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM tags WHERE id='deleted-tag'").get()?.count, 1)
  } finally {
    setDatabase(null)
    database.close()
  }
})

test('tag creation participates in the atomic workspace mutation', () => {
  const database = batchDatabase()
  try {
    const now = '2026-01-01T00:00:00.000Z'
    const tag = {
      id: 'new-tag', title: 'New tag', titleAutoGenerated: false, parentId: null, sort: 0,
      createdAt: now, updatedAt: now, deletedAt: null
    }
    assert.throws(() => applyWorkspaceMutationBatch({
      tagCreates: [tag],
      cards: { patches: [], creates: [cardFixture({ id: 'card-1' })] }
    }))
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM tags WHERE id='new-tag'").get()?.count, 0)

    applyWorkspaceMutationBatch({ tagCreates: [tag], cards: { patches: [], creates: [] } })
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM tags WHERE id='new-tag'").get()?.count, 1)
  } finally {
    setDatabase(null)
    database.close()
  }
})

test('a batch resolves nested todos and rejects a mismatched task without leaving an orphan', () => {
  const db = batchDatabase()
  try {
    createCards([cardFixture({ id: 'n', kind: 'note', cardType: 'note', contentMode: 'note' })])
    const parent = cardFixture({ id: 'parent', sourceNoteId: 'n', sourceNoteBlockId: 'p' })
    const child = cardFixture({ id: 'child', sourceNoteId: 'n', sourceNoteBlockId: 'c' })
    const input = {
      document: { version: 1 as const, documentId: 'n', blocks: [{
        id: 'p', type: 'task_list_item' as const, props: { boundTaskId: 'parent' },
        children: [{ id: 'list', type: 'task_list' as const, children: [{
          id: 'c', type: 'task_list_item' as const, props: { boundTaskId: 'child' }
        }] }]
      }] },
      markdownProjection: 'nested', plainTextProjection: 'nested', expectedRevision: 0
    }
    assert.throws(() => saveNoteBlockDocument('n', { ...input, createdBoundTasks: [parent, { ...child, sourceNoteBlockId: 'missing' }] }))
    assert.equal(db.prepare("SELECT id FROM cards WHERE id IN ('child','parent')").get(), undefined)
    saveNoteBlockDocument('n', { ...input, createdBoundTasks: [parent, child] })
    assert.equal(db.prepare("SELECT parent_id FROM cards WHERE id='child'").get()?.parent_id, parent.id)
  } finally { setDatabase(null); db.close() }
})
