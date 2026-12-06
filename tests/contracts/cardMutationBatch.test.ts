import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { setDatabase } from '../../src/main/storage/connection'
import { ensureSchema } from '../../src/main/storage/schema'
import { applyCardMutationBatch, applyWorkspaceMutationBatch, createCards, saveNoteBlockDocument } from '../../src/main/storage/writer'
import { cardFixture } from './cardFixture'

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
