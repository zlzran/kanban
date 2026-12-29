import { loadCalendarCards } from '../../src/main/storage/reader'
import { resolveRemoteConflict } from '../../src/main/storage/remoteSyncApply'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AttachmentSyncTransport } from '../../src/main/sync/attachmentSyncTransport'
import { cardFixture } from './cardFixture'
import { resetSyncBaseline, seedNextSyncBaselinePage } from '../../src/main/storage/syncBaseline'
import { patchAppSetting, patchCard, patchProject, createBoard, patchBoard, createCards, saveNoteBlockDocument, createProject, recordFocusCredit, saveFocusState } from '../../src/main/storage/writer'
import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { setDatabase } from '../../src/main/storage/connection'
import { ensureSchema } from '../../src/main/storage/schema'
import { createHabit, setHabitCheckin, archiveHabit } from '../../src/main/storage/habits'
import { createSqliteSyncStore } from './sqliteSyncStoreFixture'
import { ObjectStoreSyncTransport } from '../../src/main/sync/objectStoreSyncTransport'
import type { SyncObjectStore } from '../../src/main/sync/objectStore'
import { rememberBatch } from '../../src/main/storage/nowRecommendations'

function replicas(directory?: string) {
  const data = new Map<string, Uint8Array>()
  const objects: SyncObjectStore = {
    async list(prefix) { return { keys: [...data.keys()].filter(k => k.startsWith(prefix)), nextCursor: null } },
    async put(key, bytes, options) {
      if (options?.ifNoneMatch && data.has(key)) throw Error('immutable')
      data.set(key, bytes.slice())
    },
    async get(key) { return data.get(key) || null },
    async delete(key) { data.delete(key) }
  }
  return ['mac', 'phone', 'tablet'].map(replicaId => {
    const db = new DatabaseSync(':memory:')
    ensureSchema(db)
    db.exec("INSERT OR REPLACE INTO metadata(key,value) VALUES('workspace_sync_id','shared'),('sync_baseline_complete','1')")
    db.prepare("UPDATE metadata SET value=? WHERE key='replica_id'").run(replicaId)
    const local = createSqliteSyncStore(db)
    const entities = new ObjectStoreSyncTransport(objects, replicaId)
    const transport = directory ? new AttachmentSyncTransport(entities, objects, join(directory, replicaId), (name, bytes) => {
      if (createHash('sha256').update(bytes).digest('hex') !== name.slice(0, 64)) throw new Error('Note image hash mismatch')
    }) : entities
    const identity = { workspaceId: 'shared', replicaId }
    return { db, local, async push(beforeAck?: () => void) {
      const ops = await local.pending(100)
      const result = await transport.push(identity, ops)
      beforeAck?.()
      for (const ack of result.accepted) await local.acknowledge(ack.operationId, ack.serverRevision)
      return ops
    }, async pull() {
      const batch = await transport.pull(identity, await local.cursor(), 100)
      await local.stageRemoteBatch(batch)
      await local.stageRemoteBatch(batch)
      return local.applyStaged(100)
    } }
  })
}

const habit = { title: '读书', kind: 'boolean', weekdays: [0,1,2,3,4,5,6], startDate: '2024-01-01' }

test('habit and dated check-ins survive offline replay across three replicas without sharing recommendation history', async () => {
  const devices = replicas()
  const [mac, phone, tablet] = devices
  try {
    setDatabase(mac.db)
    const { id } = createHabit(habit)
    rememberBatch([], '2024-02-29', ['local'], [], [], true, [])
    setHabitCheckin(id, '2024-02-29', 1, 'a')
    setHabitCheckin(id, '2024-03-01', 1, 'b')
    assert.equal((await mac.push()).length, 3)
    for (const device of [phone,tablet]) {
      const result = await device.pull()
      // A tied creation timestamp can put a check-in before its habit.
      assert.equal(result.conflicts, 0)
      const retry = await device.local.applyStaged(100)
      assert.equal(retry.conflicts, 0)
      assert.equal(retry.remaining, false)
      assert.equal(result.applied + retry.applied, 3)
      assert.equal(device.db.prepare("SELECT target_at_checkin FROM habit_checkins WHERE date='2024-02-29'").get()?.target_at_checkin, 1)
      assert.equal(device.db.prepare("SELECT 1 FROM app_state WHERE key='local_now_batches'").get(), undefined)
    }
    setDatabase(phone.db)
    setHabitCheckin(id, '2024-02-29', 0, 'changed')
    archiveHabit(id)
    await phone.push()
    for (const device of [mac,tablet]) {
      const result = await device.pull()
      assert.equal(result.conflicts, 0)
      assert.equal(result.applied, 2)
      assert.deepEqual(device.db.prepare('SELECT note FROM habit_checkins ORDER BY date').all().map(r => r.note), ['changed','b'])
      assert.ok(device.db.prepare('SELECT archived_at FROM habits').get()?.archived_at)
    }
  } finally { setDatabase(null); devices.forEach(d => d.db.close()) }
})

test('future habit policy syncs and disabling it preserves existing records', async () => {
  const devices = replicas()
  const [mac, phone] = devices
  try {
    setDatabase(mac.db)
    const { id } = createHabit(habit)
    const day = '2099-01-01'
    assert.throws(() => setHabitCheckin(id, day, 1, 'early'))
    patchAppSetting('schedule_settings', { allowFutureHabitCheckins: true })
    await mac.push()
    await phone.pull()
    setDatabase(phone.db)
    setHabitCheckin(id, day, 1, 'early')
    patchAppSetting('schedule_settings', { allowFutureHabitCheckins: false })
    await phone.push()
    await mac.pull()
    setDatabase(mac.db)
    assert.throws(() => setHabitCheckin(id, day, 0, ''))
    assert.equal(mac.db.prepare('SELECT note FROM habit_checkins WHERE habit_id=? AND date=?').get(id, day)?.note, 'early')
  } finally { setDatabase(null); devices.forEach(d => d.db.close()) }
})

test('invalid dates and failed outbox writes leave no local habit changes', () => {
  const devices = replicas()
  const db = devices[0].db
  try {
    setDatabase(db)
    assert.throws(() => createHabit({ ...habit, startDate: '2025-02-29' }))
    const { id } = createHabit(habit)
    assert.throws(() => setHabitCheckin(id, '2024-02-31', 1, ''))
    db.exec("CREATE TRIGGER reject BEFORE INSERT ON sync_outbox BEGIN SELECT RAISE(ABORT,'offline fixture'); END")
    assert.throws(() => setHabitCheckin(id, '2024-02-29', 1, ''), /offline fixture/)
    assert.equal(db.prepare('SELECT 1 FROM habit_checkins').get(), undefined)
  } finally { setDatabase(null); devices.forEach(d => d.db.close()) }
})

test('focus clock, parked queue and explicit clear round-trip between devices', async () => {
  const devices = replicas()
  const [mac, phone, tablet] = devices
  const read = (device: typeof mac) => JSON.parse(String(device.db.prepare("SELECT value_json FROM app_state WHERE key='focus'").get()?.value_json))
  try {
    const clock = { sessionId: 'timer', cardId: '__global_focus__', targetType: 'global', running: true,
      startedAt: 1000, endsAt: 61000, durationMs: 60000, remainingMs: 60000,
      pausedSessions: [{ sessionId: 'marker', cardId: 'card', targetType: 'card', untimed: true, running: false,
        startedAt: 1200, endsAt: 1200, durationMs: 0, remainingMs: 0 }] }
    setDatabase(mac.db)
    assert.equal(saveFocusState(null), true)
    assert.equal((await mac.push()).length, 0)
    assert.equal(saveFocusState(clock), true)
    await mac.push()
    await phone.pull()
    assert.deepEqual(read(phone), clock)
    setDatabase(phone.db)
    const paused = { ...clock, running: false, remainingMs: 40000 }
    assert.equal(saveFocusState(paused), true)
    await phone.push()
    await mac.pull()
    assert.deepEqual(read(mac), paused)
    setDatabase(mac.db)
    assert.equal(saveFocusState(null), true)
    await mac.push()
    await phone.pull()
    await tablet.pull()
    assert.equal(read(phone), null)
    assert.equal(read(tablet), null)
  } finally { setDatabase(null); devices.forEach(d => d.db.close()) }
})

test('offline focus credits accumulate across devices and retries count once', async () => {
  const devices = replicas()
  const [mac, phone, tablet] = devices
  const credit = (id: string, minutes: number) => recordFocusCredit({
    id, minutes, journal: id === 'a' ? '完成第一步' : undefined, pomodoros: minutes / 25, targetType: 'project', targetId: 'p',
    projectId: 'p', completedAt: '2026-01-01T00:00:00Z'
  })
  try {
    setDatabase(mac.db)
    createProject({ id: 'p', title: 'Study', sort: 1 })
    await mac.push()
    await phone.pull()
    await tablet.pull()
    credit('a', 20)
    credit('a', 20)
    credit('b', 10)
    setDatabase(phone.db)
    credit('c', 15)
    await mac.push()
    assert.equal((await phone.pull()).conflicts, 0)
    await phone.push()
    for (const device of devices) {
      assert.equal((await device.pull()).conflicts, 0)
      await device.pull()
      const totals = device.db.prepare("SELECT focus_minutes, pomodoro_count FROM projects WHERE id='p'").get()
      assert.equal(device.db.prepare("SELECT journal FROM focus_records WHERE id='a'").get()?.journal, '完成第一步')
      assert.equal(device.db.prepare("SELECT journal FROM focus_records WHERE id='b'").get()?.journal, null)
      assert.equal(totals?.focus_minutes, 45)
      assert.ok(Math.abs(Number(totals?.pomodoro_count) - 1.8) < 1e-8)
      assert.equal(device.db.prepare('SELECT count(*) AS n FROM focus_records').get()?.n, 3)
    }
  } finally { setDatabase(null); devices.forEach(d => d.db.close()) }
})

test('the first baseline includes earlier focus credits exactly once', async () => {
  const devices = replicas()
  const [mac, phone] = devices
  try {
    setDatabase(mac.db)
    createProject({ id: 'p', title: 'Study', sort: 1 })
    recordFocusCredit({ id: 'first', minutes: 25, pomodoros: 1, targetType: 'project',
      targetId: 'p', projectId: 'p', completedAt: '2026-01-01T00:00:00Z' })
    resetSyncBaseline(mac.db)
    for (let i = 0; i < 30 && seedNextSyncBaselinePage(mac.db); i++) { /* drain */ }
    await mac.push()
    assert.equal((await phone.pull()).conflicts, 0)
    assert.equal(phone.db.prepare("SELECT focus_minutes FROM projects WHERE id='p'").get()?.focus_minutes, 25)
    assert.equal(phone.db.prepare('SELECT count(*) AS n FROM focus_records').get()?.n, 1)
  } finally { setDatabase(null); devices.forEach(d => d.db.close()) }
})

test('block images and generated task bindings survive edits on a second replica', async () => {
  const root = mkdtempSync(join(tmpdir(), 'note-sync-'))
  const devices = replicas(root)
  const [mac, phone, tablet] = devices
  try {
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64')
    const name = createHash('sha256').update(bytes).digest('hex') + '.png'
    mkdirSync(join(root, 'mac'))
    writeFileSync(join(root, 'mac', name), bytes)
    mkdirSync(join(root, 'tablet'))
    writeFileSync(join(root, 'tablet', name), 'interrupted download')
    const src = 'yishankanban-attachment://image/' + name
    for (const { db } of devices) db.exec(`
      INSERT INTO projects(id,title,color,sort,created_at,updated_at) VALUES('p','P','',0,'2026-01-01','2026-01-01');
      INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at) VALUES('b','p','B','',0,'2026-01-01','2026-01-01')`)
    setDatabase(mac.db)
    createCards([cardFixture({ id: 'n', boardId: 'b', kind: 'note', cardType: 'note', contentMode: 'note' })])
    const task = cardFixture({ id: 't', boardId: 'b', sourceNoteId: 'n', sourceNoteBlockId: 'item' })
    const document = { version: 1, documentId: 'n', blocks: [
      { id: 'intro', type: 'paragraph', content: [{ type: 'text', text: 'Before' }, { type: 'image', id: 'inline', props: { src, ratio: 0.25 } }] },
      { id: 'image', type: 'image', props: { src, ratio: 0.5, custom: 'keep' } },
      { id: 'list', type: 'task_list', children: [{ id: 'item', type: 'task_list_item',
        props: { checked: false, boundTaskId: 't' }, children: [{ id: 'text', type: 'paragraph', content: [{ type: 'text', text: 'Task' }] }] }] }
    ] }
    saveNoteBlockDocument('n', { document, expectedRevision: 0, createdBoundTasks: [task],
      markdownProjection: 'Before', plainTextProjection: 'Before' })
    assert.equal(mac.db.prepare('SELECT count(*) AS n FROM note_block_sync WHERE deleted_at IS NOT NULL').get()?.n, 1)
    await mac.push()
    const read = (db: DatabaseSync) => {
      const row = db.prepare("SELECT document_json,revision FROM note_documents WHERE note_id='n'").get()!
      assert.equal(db.prepare("SELECT count(*) AS n FROM entity_references WHERE source_id='item' AND target_id='t' AND reference_kind='task_binding'").get()?.n, 1)
      assert.equal(db.prepare("SELECT 1 AS ok FROM cards WHERE id='t' AND source_note_id='n' AND source_note_block_id='item' AND source_note_missing=0").get()?.ok, 1)
      const doc = JSON.parse(String(row.document_json))
      assert.deepEqual(doc.blocks.map((block: { id: string }) => block.id), ['intro', 'image', 'list'])
      assert.deepEqual(doc.blocks[0].content[1], document.blocks[0].content![1])
      assert.deepEqual(doc.blocks[1].props, document.blocks[1].props)
      return { doc, revision: row.revision }
    }
    for (const device of [phone, tablet]) {
      const result = await device.pull()
      assert.deepEqual(device.db.prepare('SELECT entity_id,apply_error FROM sync_inbox WHERE apply_error IS NOT NULL').all(), [])
      assert.equal(result.conflicts, 0)
      assert.deepEqual(readFileSync(join(root, device === phone ? 'phone' : 'tablet', name)), bytes)
      read(device.db)
    }
    setDatabase(phone.db)
    const { doc, revision } = read(phone.db)
    doc.blocks[0].content[0].text = 'After'
    saveNoteBlockDocument('n', { document: doc, expectedRevision: revision,
      markdownProjection: 'After', plainTextProjection: 'After' })
    await phone.push()
    for (const device of [mac, tablet]) {
      assert.equal((await device.pull()).conflicts, 0)
      assert.equal(read(device.db).doc.blocks[0].content[0].text, 'After')
    }
  } finally {
    setDatabase(null)
    devices.forEach(d => d.db.close())
    rmSync(root, { recursive: true, force: true })
  }
})

test('edits made during upload keep distinct receipts and reach both other replicas', async () => {
  const devices = replicas()
  const [mac] = devices
  try {
    setDatabase(mac.db)
    createProject({ id: 'p', title: 'P', sort: 1 })
    createBoard({ id: 'b', projectId: 'p', title: 'B', sort: 1,
      filter: { waiting: true, staged: true, in_progress: true, done: false, abandoned: false, deleted: false } })
    createCards([cardFixture({ id: 't', boardId: 'b', title: 'T' })])
    await mac.push()
    for (const d of devices) await d.pull()
    const rename = (version: number) => {
      patchProject('p', { title: 'P' + version })
      patchBoard('b', { title: 'B' + version })
      assert.equal(patchCard('t', { title: 'T' + version }, version).status, 'applied')
    }
    rename(1)
    const first = await mac.push(() => rename(2))
    const second = await mac.push()
    assert.deepEqual(second.map(op => op.entityType).sort(), ['board', 'card', 'project'])
    assert.ok(second.every(next => !first.some(prev => prev.operationId === next.operationId)))
    for (const d of devices) {
      assert.equal((await d.pull()).conflicts, 0)
      assert.equal(d.db.prepare(`SELECT (SELECT title FROM projects WHERE id='p') ||
        (SELECT title FROM boards WHERE id='b') || (SELECT title FROM cards WHERE id='t') AS names`).get()?.names, 'P2B2T2')
    }
  } finally { setDatabase(null); devices.forEach(d => d.db.close()) }
})

test('kanban baseline and incremental edits share filter field paths', async () => {
  const devices = replicas()
  const [mac, phone, tablet] = devices
  const filter = { waiting: false, staged: true, in_progress: false, done: true, abandoned: true, deleted: false }
  try {
    setDatabase(mac.db)
    createProject({ id: 'p', title: 'Study', sort: 1 })
    createBoard({ id: 'b', projectId: 'p', title: 'Plan', sort: 1, filter })
    resetSyncBaseline(mac.db)
    for (let page = 0; page < 30 && seedNextSyncBaselinePage(mac.db); page++) { /* drain */ }
    const baseline = (await mac.push()).find(op => op.entityType === 'board' && op.entityId === 'b')!
    assert.deepEqual(baseline.payload.filter, filter)
    assert.equal('filterPending' in baseline.payload, false)
    for (const device of [phone, tablet]) {
      assert.equal((await device.pull()).conflicts, 0)
      assert.equal(device.db.prepare("SELECT filter_pending FROM boards WHERE id='b'").get()?.filter_pending, 0)
    }
    setDatabase(phone.db)
    patchBoard('b', { filter: { ...filter, waiting: true } })
    setDatabase(tablet.db)
    patchBoard('b', { filter: { ...filter, done: false } })
    await phone.push()
    await tablet.push()
    for (const device of devices) {
      assert.equal((await device.pull()).conflicts, 0)
      const row = device.db.prepare("SELECT filter_pending, filter_done FROM boards WHERE id='b'").get()
      assert.equal(row?.filter_pending, 1)
      assert.equal(row?.filter_done, 0)
    }
  } finally { setDatabase(null); devices.forEach(d => d.db.close()) }
})

test('choosing remote after acknowledged concurrent edits resolves only the overlapping field', async () => {
  const devices = replicas()
  const [mac, phone] = devices
  try {
    setDatabase(mac.db)
    createProject({ id: 'p', title: 'Original', sort: 1 })
    await mac.push()
    await phone.pull()
    patchProject('p', { title: 'Local', sort: 2 })
    await mac.push()
    setDatabase(phone.db)
    patchProject('p', { title: 'Remote', color: '#abcdef' })
    await phone.push()
    assert.equal((await mac.pull()).conflicts, 1)
    const project = () => mac.db.prepare("SELECT title,sort,color FROM projects WHERE id='p'").get()!
    assert.deepEqual({ ...project() }, { title: 'Local', sort: 2, color: '#abcdef' })
    const conflict = mac.db.prepare('SELECT id,conflicting_fields_json FROM sync_conflicts WHERE resolved_at IS NULL').get()!
    assert.equal(conflict.conflicting_fields_json, '["title"]')
    resolveRemoteConflict(mac.db, String(conflict.id), 'use_remote')
    assert.deepEqual({ ...project() }, { title: 'Remote', sort: 2, color: '#abcdef' })
    assert.equal(mac.db.prepare('SELECT count(*) AS n FROM sync_conflicts WHERE resolved_at IS NULL').get()?.n, 0)
  } finally { setDatabase(null); devices.forEach(d => d.db.close()) }
})

for (const mode of ['keep_local', 'use_remote', 'separate', 'retry', 'newer', 'agree', 'disagree'] as const) {
  test('offline note replicas converge without hiding later edits: ' + mode, async () => {
    const devices = replicas()
    const [mac, phone] = devices
    try {
      for (const { db } of devices) db.exec(`
        INSERT INTO projects(id,title,color,sort,created_at,updated_at) VALUES('p','P','',0,'2026','2026');
        INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at) VALUES('b','p','B','',0,'2026','2026')`)
      const edit = ({ db }: typeof mac, text: string) => {
        setDatabase(db)
        const blocks = [...text].map((char, i) => ({ id: 'p' + i, type: 'paragraph' as const,
          content: [{ type: 'text' as const, text: char }] }))
        saveNoteBlockDocument('n', { document: { version: 1, documentId: 'n', blocks },
          expectedRevision: Number(db.prepare("SELECT revision FROM note_documents WHERE note_id='n'").get()!.revision),
          markdownProjection: [...text].join('\n\n'), plainTextProjection: [...text].join('\n') })
      }
      const unresolved = ({ db }: typeof mac) => db.prepare('SELECT id,entity_type FROM sync_conflicts WHERE resolved_at IS NULL').all()
      setDatabase(mac.db)
      createCards([cardFixture({ id: 'n', boardId: 'b', kind: 'note', cardType: 'note', contentMode: 'note' })])
      edit(mac, '12')
      await mac.push()
      for (const d of devices) await d.pull()
      edit(mac, 'A2')
      if (mode === 'retry') {
        await mac.push(() => edit(mac, 'B2'))
        await new Promise(resolve => setTimeout(resolve, 10))
        await mac.push()
        for (const d of devices) {
          await d.pull()
          assert.equal(unresolved(d).length, 0)
          assert.equal(String(d.db.prepare("SELECT plain_text_projection FROM note_documents WHERE note_id='n'").get()!.plain_text_projection).replace(/\s/g, ''), 'B2')
        }
        return
      }
      edit(phone, mode === 'separate' ? '1B' : 'B2')
      await mac.push()
      await phone.push()
      for (const d of devices) await d.pull()
      if (mode !== 'separate') {
        const conflict = unresolved(mac).find(r => r.entity_type === 'note_block')!
        if (mode === 'newer') edit(phone, 'C2')
        resolveRemoteConflict(mac.db, String(conflict.id), mode === 'use_remote' ? mode : 'keep_local')
        if (mode === 'agree' || mode === 'disagree') {
          const other = unresolved(phone).find(r => r.entity_type === 'note_block')!
          resolveRemoteConflict(phone.db, String(other.id), mode === 'agree' ? 'use_remote' : 'keep_local')
          await phone.push()
        }
        await mac.push()
      }
      for (const d of devices) {
        await d.pull()
        await d.pull()
        if (mode === 'disagree') {
          assert.ok(unresolved(d).some(r => r.entity_type === 'note_block'))
          continue
        }
        const protectedEdit: boolean = d === phone && mode === 'newer'
        const expected: string = protectedEdit ? 'C2' : mode === 'separate' ? 'AB' : mode === 'use_remote' ? 'B2' : 'A2'
        assert.equal(d.db.prepare('SELECT plain_text_projection FROM note_documents').get()?.plain_text_projection, [...expected].join('\n'))
        assert.equal(unresolved(d).length > 0, protectedEdit)
      }
    } finally { setDatabase(null); devices.forEach(d => d.db.close()) }
  })
}

test('check-ins arriving before their habit wait without reporting a conflict', async () => {
  const devices = replicas()
  const [mac, phone] = devices
  try {
    setDatabase(mac.db)
    const { id } = createHabit(habit)
    setHabitCheckin(id, '2024-02-29', 1, 'offline')
    mac.db.exec("UPDATE sync_outbox SET created_at='2000-01-01' WHERE entity_type='habit_checkin'")
    assert.equal((await mac.push())[0].entityType, 'habit_checkin')
    const first = await phone.pull()
    assert.equal(first.remaining, true)
    assert.equal(first.conflicts, 0)
    const retry = await phone.local.applyStaged(100)
    assert.equal(retry.remaining, false)
    assert.equal(retry.conflicts, 0)
    assert.equal(phone.db.prepare('SELECT note FROM habit_checkins').get()?.note, 'offline')
    assert.equal(phone.db.prepare('SELECT count(*) n FROM sync_conflicts').get()?.n, 0)
  } finally { setDatabase(null); devices.forEach(d => d.db.close()) }
})

test('interrupted manifest publication recovers only the original immutable operations and revisions', async () => {
  const files = new Map<string, Uint8Array>()
  let interrupt = true
  const store: SyncObjectStore = {
    async list(prefix) { return { keys: [...files.keys()].filter(k => k.startsWith(prefix)), nextCursor: null } },
    async get(key) { return files.get(key) ?? null },
    async delete(key) { files.delete(key) },
    async put(key, bytes, options) {
      if (options?.ifNoneMatch && files.has(key)) throw Error('immutable')
      if (interrupt && key.includes('/manifests/')) throw Error('offline')
      files.set(key, bytes)
    }
  }
  const transport = new ObjectStoreSyncTransport(store, 'mac')
  const identity = { workspaceId: 'shared', replicaId: 'mac' }
  const op = { operationId: 'one', entityType: 'card', entityId: 'c', operation: 'patch',
    payload: { title: 'saved' }, baseRevision: 0, entityVersion: 1, deviceId: 'mac', retryCount: 0 } as const
  await assert.rejects(transport.push(identity, [op]), /offline/)
  const original = JSON.parse(new TextDecoder().decode([...files.values()][0]))
  interrupt = false
  await assert.rejects(transport.push(identity, [{ ...op, payload: { title: 'changed' } }]))
  assert.equal(files.size, 1)
  const retry = await transport.push(identity, [{ ...op, retryCount: 1 }, { ...op, operationId: 'two' }])
  assert.deepEqual(retry.accepted, [{ operationId: 'one', serverRevision: original.operations[0].syncRevision }])
  await transport.push(identity, [{ ...op, operationId: 'two' }])
  for (const replicaId of ['phone', 'tablet']) {
    const peer = new ObjectStoreSyncTransport(store, replicaId)
    const batch = await peer.pull({ ...identity, replicaId }, null, 100)
    assert.deepEqual(batch.changes.map(change => change.changeId), ['one', 'two'])
  }
})

test('calendar replicas converge after offline rescheduling and replay across a leap day', async () => {
  const devices = replicas()
  const [mac, phone, tablet] = devices
  const read = (day: string) => loadCalendarCards({
    projectIds: ['p'], statuses: ['waiting', 'in_progress'], flaggedOnly: false,
    now: '2028-02-28T08:00', rangeStart: day + 'T00:00', rangeEnd: day + 'T23:59:59.999'
  }, null, 120).cards
  try {
    for (const { db } of devices) db.exec(`
      INSERT INTO projects(id,title,color,sort,created_at,updated_at) VALUES('p','P','',0,'2026-01-01','2026-01-01');
      INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at) VALUES('b','p','B','',0,'2026-01-01','2026-01-01')`)
    setDatabase(mac.db)
    createCards([cardFixture({ id: 'event', boardId: 'b', availableAt: '2028-02-28T09:00', dueAt: '2028-02-28T10:00' })])
    await mac.push()
    for (const replica of [mac, phone, tablet]) assert.equal((await replica.pull()).conflicts, 0)
    setDatabase(phone.db)
    const [task] = read('2028-02-28')
    const times = { availableAt: '2028-02-29T00:00', dueAt: '2028-02-29T23:59:59.999' }
    assert.equal(patchCard(task.id, times, task.recordVersion).status, 'applied')
    await phone.push()
    for (const replica of [tablet, mac, phone]) {
      setDatabase(replica.db)
      assert.equal((await replica.pull()).conflicts, 0)
      assert.equal((await replica.pull()).conflicts, 0)
      assert.equal(read('2028-02-28').length, 0)
      assert.deepEqual(read('2028-02-29').map(c => [c.id, c.availableAt, c.dueAt]), [['event', times.availableAt, times.dueAt]])
    }
  } finally {
    setDatabase(null)
    devices.forEach(d => d.db.close())
  }
})

test('cutover marker stops v1 even when its contents are unreadable', async () => {
  const objects: SyncObjectStore = {
    async list() { return { keys: [], nextCursor: null } },
    async get(key) { return key === 'yishankanban-sync/protocols/shared.json' ? new Uint8Array() : null },
    async put() { assert.fail('unexpected v1 publication') },
    async delete() { assert.fail('unexpected v1 deletion') }
  }
  const transport = new ObjectStoreSyncTransport(objects, 'mac')
  const identity = { workspaceId: 'shared', replicaId: 'mac' }
  await assert.rejects(transport.prepare('shared'), /SYNC_PROTOCOL_UPGRADE_REQUIRED/)
  await assert.rejects(transport.push(identity, []), /SYNC_PROTOCOL_UPGRADE_REQUIRED/)
  await assert.rejects(transport.pull(identity, null, 10), /SYNC_PROTOCOL_UPGRADE_REQUIRED/)
  await assert.rejects(transport.deleteRemoteWorkspace('shared','test'), /SYNC_PROTOCOL_UPGRADE_REQUIRED/)
})

test('equal workspace names never merge distinct sync identities', async () => {
  const data = new Map<string, Uint8Array>()
  const objects: SyncObjectStore = {
    async list(prefix) { return { keys: [...data.keys()].filter(k => k.startsWith(prefix)), nextCursor: null } },
    async get(key) { return data.get(key) ?? null },
    async put(key, value) { data.set(key, value) },
    async delete(key) { data.delete(key) }
  }
  const transport = new ObjectStoreSyncTransport(objects, 'mac')
  await transport.prepare('one', 'same')
  await transport.prepare('two', 'same')
  await transport.prepare('two', 'renamed')
  const items = await transport.discoverWorkspaces()
  assert.deepEqual(Object.fromEntries(items.map(item => [item.workspaceId, item.name])), { one: 'same', two: 'renamed' })
})
