import { homeDocumentId } from '../../src/shared/noteHome'
import { loadNoteDocument } from '../../src/main/storage/reader'
import { patchBoard, restoreEntity, saveCardPositions, permanentlyDelete } from '../../src/main/storage/writer'
import { captureCurrentNoteVersion, restoreNoteVersion } from '../../src/main/storage/noteVersions'
import { splitItems } from '../../src/main/storage/migrations/004SplitItems'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { ensureSchema } from '../../src/main/storage/schema'
import { migrateSchema, readSchemaVersion } from '../../src/main/storage/migrations/runner'
import { updateNoteMetadata } from '../../src/main/storage/noteMetadata'
import { attachManagedNotes, locateInactiveNote, manageNote } from '../../src/main/storage/managedNotes'
import { searchPresentation } from '../../src/renderer/src/domain/noteSearch'
import { loadDataManagementPage, searchWorkspace, loadCardEntities } from '../../src/main/storage/reader'
import { setDatabase } from '../../src/main/storage/connection'
import { orderedNoteRows } from '../../src/renderer/src/domain/noteOutline'
import { createNotes, loadNoteOutlinePage, loadNotePath, moveNote } from '../../src/main/storage/noteOutline'
import { createCards, patchCard, saveNoteBlockDocument } from '../../src/main/storage/writer'
import { cardFixture } from './cardFixture'

function fixture(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  ensureSchema(db)
  db.exec(`INSERT OR REPLACE INTO metadata(key,value) VALUES('schema_version','3');
    INSERT INTO boards(id,title,color,sort,created_at,updated_at) VALUES('b','B','',0,'a','a');
    INSERT INTO cards(id,board_id,parent_id,card_type,kind,title,content,created_at,updated_at,record_version,sync_revision)
    VALUES('n','b','d','note','note','old title','old body','a','a',171,11),
      ('d','b',NULL,'directory','task','directory','description','a','a',2,0),
      ('t','b','d','task','task','old task','task body','a','a',3,1);
    INSERT INTO note_documents(note_id,document_json,markdown_projection,revision,updated_at)
      VALUES('n','{"version":1,"documentId":"n","blocks":[{"id":"block","type":"paragraph","future":{"x":42}}]}','old body',31,'a');
    INSERT INTO note_versions(id,note_id,format,kind,source_revision,content_hash,created_at,asset_manifest_json)
      VALUES('v','n','blocks_v1','manual',30,'hash','a','["image.png"]');
    INSERT INTO entity_references VALUES('note_block','block','n','card','t','task_binding','a')`)
  return db
}

function check(db: DatabaseSync): void {
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  db.exec("INSERT INTO cards_fts(cards_fts,rank) VALUES('integrity-check',1)")
  assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
}

test('v3 split preserves hierarchy, versions, task bindings, history, metadata and FTS without duplicate payloads', () => {
  const db = fixture()
  try {
    const snapshot = () => ['SELECT id,title,content,parent_id,record_version,sync_revision,source_note_id,source_note_block_id FROM cards ORDER BY id',
      'SELECT * FROM note_documents','SELECT * FROM entity_references','SELECT * FROM note_versions','SELECT * FROM board_card_metrics',
      'SELECT * FROM sync_outbox'].map(sql => db.prepare(sql).all())
    const before = snapshot()
    assert.deepEqual(migrateSchema(db, ensureSchema).appliedVersions,[4, 5, 6])
    assert.deepEqual(snapshot(),before)
    for (const [table, id] of [['task_cards','t'],['notes','n'],['directories','d']]) {
      assert.deepEqual(db.prepare('SELECT id FROM ' + table).all().map(row => row.id), [id])
    }
    assert.deepEqual(migrateSchema(db, ensureSchema).appliedVersions,[])
    check(db)
    db.exec("UPDATE cards SET title='new title' WHERE id='n'")
    assert.equal(db.prepare("SELECT title FROM notes WHERE id='n'").get()?.title, 'new title')
    db.exec("UPDATE cards SET lifecycle_status='deleted',status='deleted' WHERE id='n'")
    assert.equal(db.prepare("SELECT revision FROM note_documents WHERE note_id='n'").get()?.revision,31)
    db.exec("DELETE FROM cards WHERE id='n'")
    assert.equal(db.prepare('SELECT count(*) n FROM note_versions').get()?.n,0)
    assert.equal(db.prepare("SELECT source_note_missing FROM cards WHERE id='t'").get()?.source_note_missing,1)
    check(db)
    db.exec("DELETE FROM boards WHERE id='b'")
    assert.equal(db.prepare("SELECT count(*) n FROM workspace_items WHERE board_id='b'").get()?.n,0)
    check(db)
  } finally { db.close() }
})

test('native outline and save results contain no task fields, stale or rejected edits create no history', () => {
  const db = fixture()
  try {
    migrateSchema(db, ensureSchema)
    setDatabase(db)
    const [created] = createNotes({ boardId: 'b', parentId: null, beforeId: null,
      entries: [{ id: 'owned', title: 'Owned', text: 'initial' }] })
    const input = { document: { version: 1, documentId: 'owned', blocks: [{ id: 'stable', type: 'paragraph',
      metadata: { name: 'keep' }, content: [{ type: 'text', text: 'new' }] }] },
      markdownProjection: 'new', plainTextProjection: 'new' }
    const before = () => ['note_versions', 'note_documents', 'note_blocks', 'note_block_sync', 'entity_references', 'notes', 'sync_outbox']
      .map(table => db.prepare('SELECT * FROM ' + table).all())
    const original = before()
    assert.throws(() => saveNoteBlockDocument('owned', { ...input, expectedRevision: 999 }))
    assert.deepEqual(before(), original)
    db.exec("CREATE TRIGGER reject_note BEFORE UPDATE ON notes BEGIN SELECT RAISE(ABORT,'injected'); END")
    assert.throws(() => saveNoteBlockDocument('owned', input), /injected/)
    assert.deepEqual(before(), original)
    db.exec('DROP TRIGGER reject_note')
    const saved = saveNoteBlockDocument('owned', input)
    assert.equal(saved.note.metadataVersion, created.metadataVersion)
    assert.equal(saved.note.markdownProjection, 'new')
    const page = loadNoteOutlinePage({ target: { boardId: 'b' }, cursor: null, limit: 10 })
    assert.deepEqual(page.entries.find(entry => entry.id === 'owned'), saved.note)
    for (const row of [created, saved.note, ...page.entries]) {
      for (const key of ['dueAt','focusMinutes','repeatEnabled','cardType','recordVersion','content']) {
        assert.equal(key in row, false, key)
      }
    }
    assert.equal('card' in saved, false)
  } finally { setDatabase(null); db.close() }
})

test('archived notes can only be restored and old paused notes retain their status', () => {
  const db = fixture()
  try {
    migrateSchema(db, ensureSchema)
    setDatabase(db)
    db.exec("UPDATE workspace_items SET lifecycle_status='archived',note_archived_at='a' WHERE id='n'")
    const archived = attachManagedNotes(loadDataManagementPage('archived', 10, null)).records.find(item => item.id === 'n')!.noteTarget!
    assert.equal(manageNote('purge', archived), false)
    assert.equal(manageNote('restore', archived), true)
    db.exec(`UPDATE workspace_items SET status='deleted',status_before_delete='abandoned',
      lifecycle_status='deleted',execution_status='in_progress' WHERE id='n'`)
    const deleted = attachManagedNotes(loadDataManagementPage('deleted', 10, null)).records.find(item => item.id === 'n')!.noteTarget!
    assert.equal(manageNote('restore', deleted), true)
    const [note] = loadCardEntities(['n'])
    assert.equal(note.lifecycleStatus, 'normal')
    assert.equal(note.executionStatus, 'paused')
    assert.equal(note.status, 'abandoned')
    assert.equal(note.noteArchivedAt, null)
  } finally { setDatabase(null); db.close() }
})

test('note search strips execution fields and resolves inherited trash without restoring it', () => {
  const db = fixture()
  try {
    migrateSchema(db, ensureSchema)
    setDatabase(db)
    const search = (cardStatuses: string[]) => searchWorkspace('old', { resultTypes: ['card'], cardStatuses }, null, 10).results
    const note = search([]).find(item => item.id === 'n')
    assert.ok(note)
    const hit = searchPresentation(note)
    assert.equal(hit.type, 'note')
    assert.equal('cardStatus' in hit, false)
    assert.equal(search(['in_progress']).some(item => item.id === 'n'), false)
    db.exec("UPDATE workspace_items SET lifecycle_status='deleted' WHERE id='d'")
    assert.equal(locateInactiveNote('n', 'deleted')?.id, 'd')
    assert.equal(locateInactiveNote('t', 'deleted'), null)
    assert.equal(locateInactiveNote('n', 'archived'), null)
    db.exec("UPDATE boards SET status='archived' WHERE id='b'")
    assert.equal(locateInactiveNote('n', 'archived')?.type, 'board')
    assert.equal(loadCardEntities(['n'])[0].lifecycleStatus, 'normal')
  } finally { setDatabase(null); db.close() }
})

test('managed notes reject stale restore and purge, preserve history on restore and never purge a task', () => {
  const db = fixture()
  try {
    migrateSchema(db, ensureSchema)
    setDatabase(db)
    const read = () => attachManagedNotes(loadDataManagementPage('deleted', 1, { type: 'card', id: 'n' })).located!.noteTarget!
    const document = () => db.prepare("SELECT document_json FROM note_documents WHERE note_id='n'").get()
    const original = document()
    updateNoteMetadata('n', { action: 'delete' }, 171)
    const first = read()
    assert.equal(first.version, 172)
    assert.equal(manageNote('restore', first), true)
    assert.deepEqual(document(), original)
    assert.ok(db.prepare("SELECT 1 FROM note_versions WHERE note_id='n'").get())
    assert.equal(manageNote('purge', first), false)
    updateNoteMetadata('n', { action: 'delete' }, 173)
    const second = read()
    const queue = () => db.prepare('SELECT * FROM sync_outbox').all()
    const before = queue()
    assert.equal(manageNote('restore', first), false)
    assert.equal(manageNote('purge', first), false)
    assert.equal(manageNote('purge', { ...second, id: 't' }), false)
    db.exec("UPDATE note_documents SET revision=revision+1 WHERE note_id='n'")
    assert.equal(manageNote('purge', second), false)
    assert.deepEqual(queue(), before)
    assert.equal(manageNote('purge', read()), true)
    assert.equal(document(), undefined)
    assert.equal(loadCardEntities(['t']).length, 1)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  } finally { setDatabase(null); db.close() }
})

test('a failed split rolls back all DDL and keeps v3 usable', () => {
  const db = fixture()
  try {
    db.exec('CREATE TABLE directories(id TEXT PRIMARY KEY)')
    assert.throws(() => migrateSchema(db,ensureSchema), /already exists/)
    assert.equal(readSchemaVersion(db),3)
    assert.equal(db.prepare("SELECT type FROM sqlite_schema WHERE name='cards'").get()?.type,'table')
    assert.equal(db.prepare("SELECT content FROM cards WHERE id='n'").get()?.content,'old body')
    check(db)
  } finally { db.close() }
})

test('sync placeholder changes type without retaining old search data or losing its identity', () => {
  const db = fixture()
  try {
    migrateSchema(db,ensureSchema)
    db.exec("INSERT INTO cards(id,board_id,title,created_at,updated_at) VALUES('remote','b','placeholder','a','a')")
    for (const kind of ['note','directory','task','recurrence_rule','note']) {
      db.prepare('UPDATE cards SET card_type=?,title=? WHERE id=?').run(kind,'remote '+kind,'remote')
      check(db)
    }
    assert.equal(db.prepare("SELECT count(*) n FROM cards_fts WHERE cards_fts MATCH 'placeholder'").get()?.n,0)
    assert.equal(db.prepare("SELECT count(*) n FROM notes WHERE id='remote'").get()?.n,1)
  } finally { db.close() }
})

test('a block save does not invalidate a pending metadata write and a stale title still conflicts', () => {
  const db = fixture()
  try {
    migrateSchema(db,ensureSchema)
    setDatabase(db)
    createCards([cardFixture({id:'new',boardId:'b',kind:'note',cardType:'note',contentMode:'note',content:''})])
    const version = Number(db.prepare("SELECT record_version FROM workspace_items WHERE id='new'").get()?.record_version)
    const result = saveNoteBlockDocument('new', { document:{version:1,documentId:'new',blocks:[
      {id:'p',type:'paragraph',content:[{type:'text',text:'searchable'}]}]},markdownProjection:'searchable',plainTextProjection:'searchable',expectedRevision:0 })
    assert.equal(result.note.metadataVersion,version)
    assert.equal(result.revision,1)
    assert.equal(patchCard('new',{title:'renamed'},version).status,'applied')
    assert.equal(patchCard('new',{title:'stale'},version).status,'conflict')
    assert.equal(db.prepare("SELECT title FROM notes WHERE id='new'").get()?.title,'renamed')
    assert.equal(db.prepare("SELECT count(*) n FROM cards_fts WHERE cards_fts MATCH 'searchable'").get()?.n,1)
    check(db)
  } finally { setDatabase(null); db.close() }
})

test('note path excludes sibling tasks and rejects hidden or cyclic ancestors', () => {
  const db = fixture()
  try {
    migrateSchema(db, ensureSchema)
    setDatabase(db)
    db.exec("INSERT INTO projects(id,title,sort,created_at,updated_at) VALUES('p','P',0,'a','a'); UPDATE boards SET project_id='p' WHERE id='b'")
    assert.deepEqual(loadNotePath('n')?.entries.map(row => [row.id, row.directChildCount]), [['d', 1], ['n', 0]])
    assert.equal(loadNotePath('t'), null)
    db.exec("UPDATE workspace_items SET lifecycle_status='deleted' WHERE id='d'")
    assert.equal(loadNotePath('n'), null)
    db.exec("UPDATE workspace_items SET lifecycle_status='normal',parent_id='n' WHERE id='d'")
    assert.equal(loadNotePath('n'), null)
  } finally { setDatabase(null); db.close() }
})

test('V4 recurrence upgrade rolls back failed writes and preserves mixed payloads', () => {
  const db = fixture()
  try {
    db.exec('ALTER TABLE cards DROP COLUMN repeat_policy')
    splitItems(db)
    db.exec(`UPDATE metadata SET value='4' WHERE key='schema_version';
      CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
      CREATE TRIGGER fail_version BEFORE INSERT ON schema_migrations WHEN NEW.version=5
        BEGIN SELECT RAISE(ABORT,'migration interrupted'); END`)
    assert.throws(() => migrateSchema(db, ensureSchema), /migration interrupted/)
    assert.equal(readSchemaVersion(db), 4)
    assert.equal(db.prepare("SELECT 1 FROM pragma_table_info('workspace_items') WHERE name='repeat_policy'").get(), undefined)
    db.exec("DROP TRIGGER fail_version; UPDATE cards SET title='Still writable' WHERE id='t'")
    assert.deepEqual(migrateSchema(db, ensureSchema).appliedVersions, [5, 6])
    assert.equal(db.prepare("SELECT title FROM cards WHERE id='t' AND repeat_policy IS NULL").get()?.title, 'Still writable')
    db.exec(`INSERT INTO cards(id,board_id,title,card_type,repeat_enabled,repeat_policy,created_at,updated_at)
      VALUES('rule','b','Rule','recurrence_rule',1,'{"count":2}','a','a')`)
    const read = () => db.prepare("SELECT repeat_policy FROM workspace_items WHERE id='rule'").get()?.repeat_policy
    assert.equal(read(), '{"count":2}')
    db.exec(`UPDATE cards SET repeat_policy='{"missed":"latest"}' WHERE id='rule'`)
    assert.equal(read(), '{"missed":"latest"}')
    db.exec(`UPDATE cards SET repeat_policy='{"count":8}', status='done' WHERE id='rule'`)
    assert.deepEqual(migrateSchema(db, ensureSchema).appliedVersions, [])
    assert.equal(read(), '{"count":8}')
    assert.equal(db.prepare("SELECT record_version FROM cards WHERE id='n'").get()?.record_version, 171)
    assert.equal(db.prepare("SELECT revision FROM note_documents WHERE note_id='n'").get()?.revision, 31)
    check(db)
  } finally { db.close() }
})

test('note batches initialize authoritative blocks, search and sync atomically', () => {
  const db = fixture()
  try {
    migrateSchema(db, ensureSchema)
    setDatabase(db)
    const entry = { id: 'seed', title: 'first', text: 'seedtext' }
    const batch = { boardId: 'b', parentId: null, beforeId: null, entries: [entry] }
    assert.throws(() => createNotes({ ...batch, entries: [entry, { ...entry, id: 'n' }] }))
    assert.equal(db.prepare("SELECT * FROM note_documents WHERE note_id='seed'").get(), undefined)
    assert.throws(() => createNotes({ ...batch, parentId: 't' }))
    createNotes(batch)
    const doc = db.prepare("SELECT * FROM note_documents WHERE note_id='seed'").get()!
    assert.equal(JSON.parse(String(doc.document_json)).blocks[0].content[0].text, 'seedtext')
    assert.equal(doc.markdown_projection, 'seedtext')
    assert.equal(db.prepare("SELECT text_preview FROM note_blocks WHERE note_id='seed'").get()?.text_preview, 'seedtext')
    assert.match(String(db.prepare("SELECT block_json FROM note_block_sync WHERE note_id='seed'").get()?.block_json), /seedtext/)
    assert.equal(db.prepare("SELECT count(*) n FROM cards_fts WHERE cards_fts MATCH 'seedtext'").get()?.n, 1)
    check(db)
  } finally { setDatabase(null); db.close() }
})

test('folded nodes stay hidden even when disconnected cycles are present', () => {
  const items = ['child','root','leaf','x','y'].map((id,sort) => ({ id, sort, parentId: ['root',null,'child','y','x'][sort] }))
  assert.deepEqual(orderedNoteRows(items, new Set(['root'])).map(row => row.note.id), ['root','x','y'])
  assert.deepEqual(orderedNoteRows(items, new Set(['child']), 'root').map(row => row.note.id), ['child'])
})

test('only tasks infer missing start time from creation, explicit historical values survive', () => {
  const db = fixture()
  try {
    migrateSchema(db, ensureSchema)
    setDatabase(db)
    const note = cardFixture({ id: 'timeless', boardId: 'b', cardType: 'note', kind: 'note',
      contentMode: 'note', content: '', startedAt: null, status: 'in_progress' })
    const task = cardFixture({ id: 'timed', boardId: 'b', startedAt: null, status: 'in_progress' })
    createCards([note, task, { ...note, id: 'legacy', startedAt: '2026-02-01T00:00:00Z' }])
    const times = new Map(loadCardEntities(['timeless', 'timed', 'legacy']).map(item => [item.id, item.startedAt]))
    assert.equal(times.get('timeless'), null)
    assert.equal(times.get('timed'), task.createdAt)
    assert.equal(times.get('legacy'), '2026-02-01T00:00:00Z')
  } finally { setDatabase(null); db.close() }
})

test('metadata accepts only note commands and preserves the block revision through rename, pause and deletion', () => {
  const db = fixture()
  try {
    migrateSchema(db, ensureSchema)
    setDatabase(db)
    const document = () => db.prepare("SELECT * FROM note_documents WHERE note_id='n'").get()
    const outbox = () => db.prepare("SELECT * FROM sync_outbox WHERE entity_id='n'").all()
    const original = document()
    for (const command of [{ action: 'rename', title: ' ' }, { action: 'delete', content: '' },
      { action: 'setStatus', status: 'deleted' }, { action: 'rename', title: 'bad', dueAt: 'tomorrow' }]) {
      assert.throws(() => updateNoteMetadata('n', command, 171))
    }
    assert.throws(() => updateNoteMetadata('t', { action: 'delete' }, 3))
    assert.throws(() => updateNoteMetadata('n', { action: 'delete' }, undefined))
    const renamed = updateNoteMetadata('n', { action: 'rename', title: 'searchtitle' }, 171)
    assert.equal(renamed.note.metadataVersion, 172)
    assert.equal(renamed.note.title, 'searchtitle')
    assert.equal(db.prepare("SELECT count(*) n FROM cards_fts WHERE cards_fts MATCH 'searchtitle'").get()?.n, 1)
    const pending = outbox()
    assert.equal(updateNoteMetadata('n', { action: 'delete' }, 171).status, 'conflict')
    assert.deepEqual(updateNoteMetadata('n', { action: 'rename', title: 'searchtitle' }, 172).fields, [])
    assert.deepEqual(outbox(), pending)
    const paused = updateNoteMetadata('n', { action: 'setStatus', status: 'paused' }, 172)
    assert.equal('executionStatus' in paused.note, false)
    assert.equal(paused.note.status, 'paused')
    const removed = updateNoteMetadata('n', { action: 'delete' }, 173)
    assert.equal(removed.note.lifecycle, 'deleted')
    assert.equal(removed.note.previousStatus, 'paused')
    assert.equal(removed.note.status, 'paused')
    assert.deepEqual(removed.affectedSourceTaskIds, ['t'])
    assert.equal(loadCardEntities(['t'])[0].lifecycleStatus, 'normal')
    assert.equal(updateNoteMetadata('n', { action: 'rename', title: 'late' }, 174).status, 'conflict')
    assert.deepEqual(document(), original)
    assert.equal(outbox().length, 1)
    assert.equal(outbox()[0].entity_version, 174)
    assert.equal(JSON.parse(String(outbox()[0].payload_json)).title, 'searchtitle')
    check(db)
  } finally { setDatabase(null); db.close() }
})

test('failed outbox writes roll back note title, search, deletion and source links together', () => {
  const db = fixture()
  try {
    migrateSchema(db, ensureSchema)
    setDatabase(db)
    db.exec("CREATE TRIGGER fail_note_sync BEFORE INSERT ON sync_outbox BEGIN SELECT RAISE(ABORT,'injected'); END")
    const snapshot = () => ['workspace_items','notes','note_documents','entity_references','sync_outbox'].map(table =>
      db.prepare('SELECT * FROM ' + table).all())
    const original = snapshot()
    for (const command of [{ action: 'rename', title: 'invisible' }, { action: 'delete' }, { action: 'setStatus', status: 'done' }]) {
      assert.throws(() => updateNoteMetadata('n', command, 171), /injected/)
      assert.deepEqual(snapshot(), original)
      check(db)
    }
  } finally { setDatabase(null); db.close() }
})

test('note pages count only visible outline entries and order inserts across page boundaries', () => {
  const db = fixture()
  try {
    migrateSchema(db, ensureSchema)
    setDatabase(db)
    const insert = (ids: string[], beforeId: string | null = null) => createNotes({
      boardId: 'b', parentId: 'd', beforeId, entries: ids.map(id => ({ id, title: id, text: '' }))
    })
    insert(['a1', 'a3'])
    insert(['a2'], 'a3')
    const roots = loadNoteOutlinePage({ target: { boardId: 'b' }, cursor: null, limit: 1 })
    assert.equal(roots.entries[0].directChildCount, 4)
    const first = loadNoteOutlinePage({ target: { parentId: 'd' }, cursor: null, limit: 2 })
    assert.equal(first.rootCount, 4)
    assert.deepEqual(first.entries.map(item => item.id), ['a1','a2'])
    const next = loadNoteOutlinePage({ target: { parentId: 'd' }, cursor: first.nextCursor, limit: 2 })
    assert.deepEqual(next.entries.map(item => item.id), ['a3','n'])
    assert.equal(next.nextCursor, null)
    assert.throws(() => loadNoteOutlinePage({ target: { parentId: 't' }, cursor: null, limit: 1 }))
    check(db)
  } finally { setDatabase(null); db.close() }
})

test('note subtree moves reject stale positions and cycles, and roll back the entire branch on sync failure', () => {
  const db = fixture()
  try {
    migrateSchema(db, ensureSchema)
    setDatabase(db)
    db.exec("INSERT INTO boards(id,title,color,sort,created_at,updated_at) VALUES('dest','Destination','',1,'a','a')")
    const child = (id: string, parentId: string) => createNotes({ boardId: 'b', parentId, beforeId: null,
      entries: [{ id, title: id, text: 'original' }] })[0]
    child('nested','n')
    const hidden = child('hidden','nested')
    updateNoteMetadata('hidden', { action: 'delete' }, hidden.metadataVersion)
    const source = loadCardEntities(['n'])[0]
    const move = { id: 'n', sourceBoardId: 'b', sourceParentId: 'd', sourceSort: source.sort,
      boardId: 'dest', parentId: null, beforeId: null }
    assert.equal(moveNote({ ...move, boardId: 'b', parentId: 'nested' }).status, 'invalid')
    assert.equal(moveNote({ ...move, sourceSort: 99 }).status, 'conflict')
    const rows = () => db.prepare("SELECT id,board_id,parent_id,record_version FROM workspace_items ORDER BY id").all()
    const original = rows()
    const docs = () => db.prepare("SELECT * FROM note_documents ORDER BY note_id").all()
    const before = docs()
    db.exec("CREATE TRIGGER fail_nested BEFORE INSERT ON sync_outbox WHEN NEW.entity_id='nested' BEGIN SELECT RAISE(ABORT,'injected'); END")
    assert.throws(() => moveNote(move), /injected/)
    assert.deepEqual(rows(), original)
    db.exec('DROP TRIGGER fail_nested')
    assert.equal(moveNote(move).status, 'applied')
    assert.equal(moveNote(move).status, 'conflict')
    assert.deepEqual(rows().filter(row => row.board_id === 'dest').map(row => row.id), ['hidden','n','nested'])
    assert.equal(loadCardEntities(['hidden'])[0].lifecycleStatus, 'deleted')
    assert.deepEqual(docs(), before)
    assert.equal(db.prepare("SELECT count(*) n FROM sync_outbox WHERE json_extract(payload_json,'$.boardId')='dest' AND entity_type='card'").get()?.n, 3)
    check(db)
  } finally { setDatabase(null); db.close() }
})

test('a development V3 recurrence workspace keeps its policy and acquires reminder settings', () => {
  const db = fixture()
  try {
    db.exec(`DROP TABLE card_reminder_settings;
      CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations VALUES(3,'recurrence_policy','a');
      UPDATE cards SET card_type='recurrence_rule', repeat_enabled=1, repeat_policy='{"count":6}' WHERE id='t'`)
    assert.deepEqual(migrateSchema(db, ensureSchema).appliedVersions, [4, 5, 6])
    assert.equal(db.prepare("SELECT repeat_policy FROM cards WHERE id='t'").get()?.repeat_policy, '{"count":6}')
    db.prepare('SELECT specs_json FROM card_reminder_settings LIMIT 0').all()
    check(db)
  } finally { db.close() }
})

test('home writes roll back on failure and follow owner metadata, moves, history and lifecycle', () => {
  const db = fixture()
  try {
    migrateSchema(db, ensureSchema)
    setDatabase(db)
    db.exec("INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at) VALUES('dest','','Destination','',1,'a','a')")
    const dir = homeDocumentId('directory', 'd')
    const board = homeDocumentId('kanban', 'dest')
    const write = (id: string, text: string) => {
      const { document, revision } = loadNoteDocument(id)
      document.blocks[0].content = [{ type: 'text', text }]
      return saveNoteBlockDocument(id, { document, expectedRevision: revision, markdownProjection: text, plainTextProjection: text })
    }
    const version = () => db.prepare("SELECT record_version FROM workspace_items WHERE id='d'").get()!.record_version
    const original = version()
    db.exec("CREATE TRIGGER reject_home BEFORE INSERT ON note_documents BEGIN SELECT RAISE(ABORT,'injected'); END")
    assert.throws(() => write(dir, 'Rollback'))
    assert.equal(db.prepare('SELECT 1 FROM cards WHERE id=?').get(dir), undefined)
    assert.equal(db.prepare('SELECT 1 FROM sync_outbox WHERE entity_id=?').get(dir), undefined)
    db.exec('DROP TRIGGER reject_home')
    const first = write(dir, 'First')
    const history = captureCurrentNoteVersion(dir, 'manual', 'original')
    write(dir, 'Second')
    assert.equal(restoreNoteVersion(dir, history.id).plainTextProjection, 'First')
    assert.equal(version(), original)
    assert.equal(loadNoteDocument(dir).document.blocks[0].id, first.document.blocks[0].id)
    patchCard('d', { title: 'Renamed folder' }, Number(original))
    assert.equal(db.prepare('SELECT title FROM cards WHERE id=?').get(dir)?.title, 'Renamed folder')
    write(board, 'Independent')
    patchBoard('dest', { title: 'Renamed kanban' })
    assert.equal(db.prepare('SELECT title FROM cards WHERE id=?').get(board)?.title, 'Renamed kanban')
    saveCardPositions([{ id: 'd', boardId: 'dest', parentId: null, sort: 1 }])
    assert.equal(db.prepare('SELECT board_id FROM cards WHERE id=?').get(dir)?.board_id, 'dest')
    assert.equal(loadNoteDocument(dir).plainTextProjection, 'First')
    patchCard('d', { lifecycleStatus: 'deleted', status: 'deleted' }, Number(version()))
    assert.throws(() => write(dir, 'Hidden'))
    restoreEntity('card', 'd')
    assert.equal(loadNoteDocument(dir).plainTextProjection, 'First')
    patchBoard('dest', { status: 'archived' })
    assert.throws(() => write(board, 'Hidden'))
    restoreEntity('board', 'dest')
    assert.equal(loadNoteDocument(board).plainTextProjection, 'Independent')
    permanentlyDelete('card', 'd')
    assert.equal(db.prepare('SELECT 1 FROM note_documents WHERE note_id=?').get(dir), undefined)
    assert.equal(loadNoteDocument(board).plainTextProjection, 'Independent')
    check(db)
  } finally { setDatabase(null); db.close() }
})
