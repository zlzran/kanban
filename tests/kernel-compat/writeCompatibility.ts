import { createHabit, loadHabitPage, setHabitCheckin } from '../../src/main/storage/habits'
import { cardFixture } from '../contracts/cardFixture'
import { homeDocumentId } from '../../src/shared/noteHome'
import { loadCardReminderSettings, saveCardReminderSettings, reconcileCardReminders } from '../../src/main/storage/reminders'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { applyStagedRemoteChanges } from '../../src/main/storage/remoteSyncApply'
import { loadNoteDocument, loadBoardStatistics, loadBoardCardPage, loadCardChildren, searchWorkspace } from '../../src/main/storage/reader'
import { saveNoteBlockDocument, patchCard } from '../../src/main/storage/writer'
import { parseNoteBlockDocument, projectNoteBlockDocument } from '../../src/shared/utils/noteBlocks'
import { closeStorage, openDatabase, setDatabase } from '../../src/main/storage/connection'
import { createBoard, createProject, createTag, patchBoard, patchProject, patchTag } from '../../src/main/storage/writer'

const directory = mkdtempSync(join(tmpdir(), 'yishankanban-kernel-write-compat-'))
const electronPath = join(directory, 'electron.sqlite')
const kernelPath = join(directory, 'kernel.sqlite')
const token = 'write-compatibility-token'
let child: ChildProcess | null = null

async function startKernel(): Promise<string> {
  child = spawn(resolve('build/native/yishankanban-kernel'), ['--workspace', kernelPath, '--allow-writes'], {
    env: { ...process.env, YISHANKANBAN_KERNEL_TOKEN: token }, stdio: ['ignore', 'pipe', 'pipe']
  })
  return await new Promise<string>((resolveReady, reject) => {
    if (!child?.stdout || !child.stderr) return reject(new Error('Kernel streams unavailable'))
    const lines = createInterface({ input: child.stdout })
    const errors: Buffer[] = []
    child.stderr.on('data', (chunk: Buffer) => errors.push(chunk))
    child.once('exit', (code) => reject(new Error(`Kernel exited before ready (${code}): ${Buffer.concat(errors).toString()}`)))
    lines.once('line', (line) => {
      try { resolveReady((JSON.parse(line) as { address: string }).address) } catch (error) { reject(error) }
    })
  })
}

function tagRow(filename: string): Record<string, unknown> {
  const database = new DatabaseSync(filename, { readOnly: true })
  try {
    return database.prepare(`SELECT id,title,title_auto_generated,parent_id,sort,deleted_at,
      record_version,sync_revision FROM tags WHERE id='tag-1'`).get() as Record<string, unknown>
  } finally { database.close() }
}

function tagOutbox(filename: string): Record<string, unknown> {
  const database = new DatabaseSync(filename, { readOnly: true })
  try {
    const row = database.prepare(`SELECT entity_type,entity_id,operation,payload_json,base_revision,entity_version
      FROM sync_outbox WHERE coalesce_key='tag:tag-1'`).get() as Record<string, unknown>
    const payload = JSON.parse(String(row.payload_json)) as Record<string, unknown>
    return { entityType: row.entity_type, entityId: row.entity_id, operation: row.operation,
      baseRevision: row.base_revision, entityVersion: row.entity_version, title: payload.title, sort: payload.sort }
  } finally { database.close() }
}

function projectRow(filename: string): Record<string, unknown> {
  const database = new DatabaseSync(filename, { readOnly: true })
  try {
    return database.prepare(`SELECT id,title,title_auto_generated,color,sort,focus_minutes,pomodoro_count,
      deleted_at,archived_at,record_version,sync_revision FROM projects WHERE id='project-1'`).get() as Record<string, unknown>
  } finally { database.close() }
}

function projectOutbox(filename: string): Record<string, unknown> {
  const database = new DatabaseSync(filename, { readOnly: true })
  try {
    const row = database.prepare(`SELECT entity_type,entity_id,operation,payload_json,base_revision,entity_version
      FROM sync_outbox WHERE coalesce_key='project:project-1'`).get() as Record<string, unknown>
    const payload = JSON.parse(String(row.payload_json)) as Record<string, unknown>
    return { entityType: row.entity_type, entityId: row.entity_id, operation: row.operation,
      baseRevision: row.base_revision, entityVersion: row.entity_version, title: payload.title, color: payload.color, sort: payload.sort }
  } finally { database.close() }
}

function kanbanRow(filename: string): Record<string, unknown> {
  const database = new DatabaseSync(filename, { readOnly: true })
  try {
    return database.prepare(`SELECT id,project_id,status,status_changed_at,title,title_auto_generated,color,sort,height,execution_mode,
      focus_minutes,pomodoro_count,filter_pending,filter_staged,filter_in_progress,filter_done,filter_abandoned,filter_deleted,
      deleted_at,record_version,sync_revision FROM boards WHERE id='kanban-1'`).get() as Record<string, unknown>
  } finally { database.close() }
}

function kanbanOutbox(filename: string): Record<string, unknown> {
  const database = new DatabaseSync(filename, { readOnly: true })
  try {
    const row = database.prepare(`SELECT entity_type,entity_id,operation,payload_json,base_revision,entity_version
      FROM sync_outbox WHERE coalesce_key='board:kanban-1'`).get() as Record<string, unknown>
    const payload = JSON.parse(String(row.payload_json)) as Record<string, unknown>
    return { entityType: row.entity_type, entityId: row.entity_id, operation: row.operation,
      baseRevision: row.base_revision, entityVersion: row.entity_version, title: payload.title,
      executionMode: payload.executionMode, filter: payload.filter }
  } finally { database.close() }
}

async function main(): Promise<void> {
  const electronDatabase = openDatabase(electronPath)
  setDatabase(electronDatabase)
  const tag = {
    id: 'tag-1', title: 'Important', titleAutoGenerated: false, parentId: null, sort: 1,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', deletedAt: null
  }
  assert.equal(createTag(tag), true)
  assert.equal(patchTag('tag-1', { title: 'Urgent', sort: 2 }), true)
  const project = {
    id: 'project-1', title: 'Project', titleAutoGenerated: false, color: '#123456', sort: 1,
    focusMinutes: 0, pomodoroCount: 0, createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z', deletedAt: null, archivedAt: null
  }
  assert.equal(createProject(project), true)
  assert.equal(patchProject('project-1', { title: 'Renamed', color: '#654321', sort: 2 }), true)
  const kanban = {
    id: 'kanban-1', projectId: 'project-1', status: 'active' as const, statusChangedAt: null,
    title: 'Kanban', titleAutoGenerated: false, color: '#abcdef', sort: 0, height: null,
    executionMode: 'parallel' as const, focusMinutes: 0, pomodoroCount: 0,
    filter: { waiting: true, staged: false, in_progress: true, done: false, abandoned: false, deleted: false }
  }
  assert.equal(createBoard(kanban), true)
  assert.equal(patchBoard('kanban-1', { title: 'Renamed kanban', executionMode: 'serial', filter: { ...kanban.filter, done: true } }), true)
  closeStorage()

  const kernelDatabase = openDatabase(kernelPath)
  kernelDatabase.close()
  const address = await startKernel()
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
  const createBody = JSON.stringify({ commandId: 'command-create-1', payload: { ...tag, recordVersion: 1, syncRevision: 0 } })
  const createdResponse = await fetch(`http://${address}/v1/tags`, { method: 'POST', headers, body: createBody })
  assert.equal(createdResponse.status, 200)
  const created = await createdResponse.json() as { ok: true; data: { event: { eventId: string } } }
  const replayResponse = await fetch(`http://${address}/v1/tags`, { method: 'POST', headers, body: createBody })
  const replayed = await replayResponse.json() as typeof created
  assert.equal(replayed.data.event.eventId, created.data.event.eventId)
  const patchedResponse = await fetch(`http://${address}/v1/tags/tag-1`, {
    method: 'PATCH', headers,
    body: JSON.stringify({ commandId: 'command-patch-1', expectedRecordVersion: 1, payload: { title: 'Urgent', sort: 2 } })
  })
  assert.equal(patchedResponse.status, 200)
  const eventsResponse = await fetch(`http://${address}/v1/events?after=0&limit=100`, { headers })
  const events = await eventsResponse.json() as { ok: true; data: Array<{ sequence: number; operation: string }> }
  assert.deepEqual(events.data.map((event) => [event.sequence, event.operation]), [[1, 'created'], [2, 'updated']])
  const cursorResponse = await fetch(`http://${address}/v1/events/cursor`, { headers })
  const cursor = await cursorResponse.json() as { ok: true; data: { sequence: number } }
  assert.equal(cursor.data.sequence, 2)

  assert.deepEqual(tagRow(kernelPath), tagRow(electronPath))
  assert.deepEqual(tagOutbox(kernelPath), tagOutbox(electronPath))
  const waitingEvents = fetch(`http://${address}/v1/events?after=2&limit=100&waitMs=2000`, { headers })
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 100))
  const livePatch = await fetch(`http://${address}/v1/tags/tag-1`, {
    method: 'PATCH', headers,
    body: JSON.stringify({ commandId: 'command-patch-live', expectedRecordVersion: 2, payload: { title: 'Live' } })
  })
  assert.equal(livePatch.status, 200)
  const delivered = await (await waitingEvents).json() as { ok: true; data: Array<{ sequence: number }> }
  assert.deepEqual(delivered.data.map((event) => event.sequence), [3])
  const resumedValue = await (await fetch(`http://${address}/v1/events?after=2&limit=100&waitMs=0`, { headers })).json()
  const resumed = resumedValue as { ok: true; data: Array<{ sequence: number }> }
  assert.deepEqual(resumed.data.map((event) => event.sequence), [3])

  const createdProject = await fetch(`http://${address}/v1/projects`, {
    method: 'POST', headers,
    body: JSON.stringify({ commandId: 'command-project-create', payload: { ...project, recordVersion: 1, syncRevision: 0 } })
  })
  assert.equal(createdProject.status, 200)
  const patchedProject = await fetch(`http://${address}/v1/projects/project-1`, {
    method: 'PATCH', headers,
    body: JSON.stringify({ commandId: 'command-project-patch', expectedRecordVersion: 1,
      payload: { title: 'Renamed', color: '#654321', sort: 2 } })
  })
  assert.equal(patchedProject.status, 200)
  assert.deepEqual(projectRow(kernelPath), projectRow(electronPath))
  assert.deepEqual(projectOutbox(kernelPath), projectOutbox(electronPath))
  const createdKanban = await fetch(`http://${address}/v1/kanbans`, {
    method: 'POST', headers, body: JSON.stringify({ commandId: 'command-kanban-create', payload: kanban })
  })
  assert.equal(createdKanban.status, 200)
  const patchedKanban = await fetch(`http://${address}/v1/kanbans/kanban-1`, {
    method: 'PATCH', headers, body: JSON.stringify({ commandId: 'command-kanban-patch', expectedRecordVersion: 1,
      payload: { title: 'Renamed kanban', executionMode: 'serial', filter: { ...kanban.filter, done: true } } })
  })
  assert.equal(patchedKanban.status, 200)
  assert.deepEqual(kanbanRow(kernelPath), kanbanRow(electronPath))
  assert.deepEqual(kanbanOutbox(kernelPath), kanbanOutbox(electronPath))

  const mac = openDatabase(kernelPath)
  setDatabase(mac)
  const plan = { title: '长跑', kind: 'duration', unit: '分钟', targetValue: 10,
    weekdays: [0, 1, 2, 3, 4, 5, 6], monthDays: [], startDate: '2024-02-29', color: '#4f9688' }
  const run = createHabit(plan)
  setHabitCheckin(run.id, '2024-02-29', 10, '原始目标')
  const habitURL = `http://${address}/v1/habits/${run.id}`
  const editedHabit = await fetch(habitURL, { method: 'PUT', headers, body: JSON.stringify({
    commandId: 'edit-habit-target', expectedRecordVersion: run.recordVersion, payload: { ...plan, targetValue: 30 }
  }) })
  assert.equal(editedHabit.status, 200)
  const stale = { value: 10, note: '过期备注', target: 10 }
  assert.throws(() => setHabitCheckin(run.id, '2024-02-29', 0, '', stale), /HISTORY_CONFLICT/)
  const rejected = await fetch(`${habitURL}/checkins/2024-02-29`, { method: 'PUT', headers,
    body: JSON.stringify({ commandId: 'stale-habit-note', value: 0, note: '', expected: stale }) })
  assert.equal(rejected.status, 409)
  for (const date of ['2024-02-29', '2024-03-01']) {
    const expected = date === '2024-02-29' ? { value: 10, note: '原始目标', target: 10 } : { value: 0, note: '', target: 30 }
    const check = await fetch(`${habitURL}/checkins/${date}`, { method: 'PUT', headers,
      body: JSON.stringify({ commandId: 'check-' + date, value: 12, note: '复核', expected }) })
    assert.equal(check.status, 200)
  }
  const result = loadHabitPage('2024-02-29', '2024-03-01')
  assert.deepEqual(result.checkins.map(c => [c.targetAtCheckin, c.completed]), [[10, true], [30, false]])
  assert.equal(result.habits[0].statisticsCompletedDays, 1)

  mac.exec(`INSERT INTO cards(id,board_id,title,kind,card_type,status,execution_status,sort,created_at,updated_at)
    VALUES('note-a','kanban-1','Note','note','note','in_progress','in_progress',1,datetime('now'),datetime('now'))`)
  mac.exec(`INSERT INTO cards(id,board_id,title,kind,card_type,status,execution_status,sort,created_at,updated_at)
    VALUES('fixed-task','kanban-1','Task','task','task','in_progress','in_progress',2,datetime('now'),datetime('now'))`)
  const specs = saveCardReminderSettings('fixed-task', [
    { anchor: 'at', at: '2099-05-01T09:00:00.000Z', offsetMinutes: 0 },
    { anchor: 'due', offsetMinutes: 90 }
  ])
  const fixedId = mac.prepare("SELECT id FROM reminders WHERE card_id='fixed-task' AND anchor='at'").get()?.id
  assert.ok(fixedId)
  const schedule = await fetch(`http://${address}/v1/cards/fixed-task`, {
    method: 'PATCH', headers,
    body: JSON.stringify({ commandId: 'move-reminder-due', expectedRecordVersion: 1, payload: { dueAt: '2099-05-01T12:00:00.000Z' } })
  })
  assert.equal(schedule.status, 200)
  assert.equal(mac.prepare("SELECT id FROM reminders WHERE card_id='fixed-task' AND anchor='at'").get()?.id, fixedId)
  assert.equal(mac.prepare("SELECT trigger_at FROM reminders WHERE card_id='fixed-task' AND anchor='due'").get()?.trigger_at, '2099-05-01T10:30:00.000Z')
  reconcileCardReminders(mac, 'fixed-task')
  assert.deepEqual(loadCardReminderSettings('fixed-task'), specs)
  assert.equal(mac.prepare("SELECT id FROM reminders WHERE card_id='fixed-task' AND anchor='at'").get()?.id, fixedId)
  mac.exec(`INSERT INTO app_state(key,value_json,updated_at) VALUES('schedule_settings',
    '{"defaultStartReminderMinutes":15,"defaultDueReminderMinutes":30}',datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json`)
  const start = await fetch(`http://${address}/v1/cards/fixed-task`, {
    method: 'PATCH', headers,
    body: JSON.stringify({ commandId: 'add-start-with-default', expectedRecordVersion: 2, payload: { availableAt: '2099-05-01T10:00:00.000Z' } })
  })
  assert.equal(start.status, 200)
  assert.deepEqual(loadCardReminderSettings('fixed-task'), [...specs, { anchor: 'start', offsetMinutes: 15 }])
  assert.equal(mac.prepare("SELECT trigger_at FROM reminders WHERE card_id='fixed-task' AND anchor='start'").get()?.trigger_at, '2099-05-01T09:45:00.000Z')
  assert.equal(mac.prepare("SELECT id FROM reminders WHERE card_id='fixed-task' AND anchor='at'").get()?.id, fixedId)
  const imageName = 'a'.repeat(64) + '.png'
  const document = parseNoteBlockDocument({ version: 1, documentId: 'note-a', blocks: [
    { id: 'p', type: 'paragraph', metadata: { name: '正文' }, content: [
      { type: 'text', text: 'Mac' },
      { type: 'image', id: 'img', props: { src: 'yishankanban-attachment://image/' + imageName, alt: '截图', width: 280 },
        metadata: { name: '示例', aliases: ['别名', 'illustration'], memo: '备注' } }
    ] },
    { id: 'untouched', type: 'paragraph', content: [{ type: 'text', text: 'untouched' }] }
  ] })
  const ownerVersion = () => mac.prepare("SELECT record_version FROM workspace_items WHERE id='note-a'").get()?.record_version
  const originalVersion = ownerVersion()
  assert.ok(mac.prepare("SELECT 1 FROM notes WHERE id='note-a'").get())
  assert.equal(mac.prepare("SELECT 1 FROM task_cards WHERE id='note-a'").get(), undefined)
  const saved = saveNoteBlockDocument('note-a', { document, ...projectNoteBlockDocument(document) })
  assert.equal(saved.note.metadataVersion, originalVersion)
  assert.equal(saved.note.kind, 'note')
  assert.equal('card' in saved, false)
  const versions = () => mac.prepare("SELECT block_id,record_version FROM note_block_sync WHERE note_id='note-a' ORDER BY block_id").all()
  const before = versions()
  const url = `http://${address}/v1/notes/note-a/document`
  const read = await fetch(url, { headers })
  assert.equal(read.status, 200)
  const edited = (await read.json()).data.document
  assert.deepEqual(edited, JSON.parse(JSON.stringify(document)))
  edited.blocks[0].content[0].text = 'Kernel'
  const response = await fetch(url, { method: 'PUT', headers, body: JSON.stringify({
    commandId: 'image-edit', expectedRevision: saved.revision, document: edited
  }) })
  assert.equal(response.status, 200, await response.text())
  const loaded = loadNoteDocument('note-a')
  assert.deepEqual(versions()[1], before[1], 'unchanged Mac block must not be rewritten by Kernel')
  const after = versions()
  const roundTrip = saveNoteBlockDocument('note-a', { document: loaded.document, expectedRevision: loaded.revision,
    ...projectNoteBlockDocument(loaded.document) })
  assert.equal(roundTrip.note.metadataVersion, originalVersion)
  assert.equal(roundTrip.note.markdownProjection, loaded.markdownProjection)
  assert.equal(ownerVersion(), originalVersion, 'Mac and Kernel projections must not change metadata version')
  assert.equal(mac.prepare("SELECT markdown_projection FROM notes WHERE id='note-a'").get()?.markdown_projection, loaded.markdownProjection)
  mac.exec("INSERT INTO cards_fts(cards_fts,rank) VALUES('integrity-check',1)")
  assert.deepEqual(versions(), after, 'Mac must not rewrite blocks solely because Go sorted JSON keys')
  const version = mac.prepare("SELECT asset_manifest_json FROM note_versions WHERE note_id='note-a' AND source_revision=?").get(saved.revision)
  assert.deepEqual(JSON.parse(String(version?.asset_manifest_json)), [imageName])
  assert.deepEqual(loaded.document, parseNoteBlockDocument(edited))
  assert.equal(loaded.markdownProjection, projectNoteBlockDocument(edited).markdownProjection)
  assert.equal(loaded.plainTextProjection, projectNoteBlockDocument(edited).plainTextProjection)
  assert.ok(mac.prepare("SELECT 1 FROM note_blocks WHERE block_id='img' AND memo='备注' AND block_name='示例'").get())
  for (const query of ['别名', 'illustration', '备注']) {
    const search = await fetch(`http://${address}/v1/references/targets/query`, {
      method: 'POST', headers, body: JSON.stringify({ query, limit: 10 })
    })
    assert.equal(search.status, 200)
    const [hit] = (await search.json()).data
    assert.equal(hit.targetId, 'img')
    assert.equal(hit.title, '示例')
    assert.equal(hit.preview, '截图')
  }
  // Mac detects a competing edit, Kernel chooses a version, Mac reads the
  // resulting document and the outgoing resolution from the same workspace.
  const remoteBlock = structuredClone(edited.blocks[0])
  remoteBlock.content[0].text = 'Chosen on Kernel'
  mac.prepare(`INSERT INTO sync_inbox(change_id,revision,entity_type,entity_id,operation,payload_json,device_id,changed_at)
    VALUES('competing-note',42,'note_block','p','patch',?,'peer',?)`)
    .run(JSON.stringify({ block: remoteBlock }), new Date().toISOString())
  assert.equal(applyStagedRemoteChanges(mac, 100).conflicts, 1)
  const conflict = mac.prepare("SELECT id FROM sync_conflicts WHERE change_id='competing-note'").get()!
  const choice = await fetch(`http://${address}/v1/sync/conflicts/${conflict.id}/resolve`, {
    method: 'POST', headers, body: JSON.stringify({ resolution: 'use_remote' })
  })
  assert.equal(choice.status, 200, await choice.text())
  const outgoing = mac.prepare("SELECT payload_json,base_revision FROM sync_outbox WHERE entity_type='note_block' AND entity_id='p' AND synced_at IS NULL").get()!
  const patch = JSON.parse(String(outgoing.payload_json))
  assert.deepEqual(patch.resolvedNoteFields, { block: 42 })
  assert.equal(patch.block.content[0].text, 'Chosen on Kernel')
  assert.match(loadNoteDocument('note-a').plainTextProjection, /Chosen on Kernel/)
  assert.ok(mac.prepare("SELECT 1 FROM note_blocks WHERE block_id='img' AND memo='备注'").get())
  mac.exec(`INSERT INTO cards(id,board_id,title,kind,card_type,is_directory,status,execution_status,sort,created_at,updated_at)
    VALUES('home-folder','kanban-1','Folder','task','directory',1,'in_progress','in_progress',3,datetime('now'),datetime('now'))`)
  const stats = () => loadBoardStatistics(['kanban-1'])['kanban-1']
  const beforeHomes = stats()
  const rootsBefore = loadBoardCardPage('kanban-1', null, 30).rootCount
  for (const kind of ['directory', 'kanban'] as const) {
    const id = homeDocumentId(kind, kind === 'directory' ? 'home-folder' : 'kanban-1')
    const empty = loadNoteDocument(id)
    assert.equal(empty.revision, 0)
    assert.equal(mac.prepare('SELECT 1 FROM workspace_items WHERE id=?').get(id), undefined)
    const doc = empty.document
    doc.blocks[0].content = [{ type: 'text', text: 'Homepage ' + kind }]
    const input = { document: doc, expectedRevision: 0, ...projectNoteBlockDocument(doc) }
    const first = saveNoteBlockDocument(id, input)
    assert.throws(() => saveNoteBlockDocument(id, input))
    const url = `http://${address}/v1/notes/${encodeURIComponent(id)}/document`
    const read = await fetch(url, { headers })
    assert.equal(read.status, 200)
    const page = (await read.json()).data.document
    assert.equal(page.blocks[0].id, doc.blocks[0].id)
    page.blocks[0].content[0].text = 'Edited homepage ' + kind
    const written = await fetch(url, { method: 'PUT', headers, body: JSON.stringify({
      commandId: 'home-roundtrip-' + kind, expectedRevision: first.revision, document: page
    }) })
    assert.equal(written.status, 200, await written.text())
    assert.equal(loadNoteDocument(id).plainTextProjection, 'Edited homepage ' + kind)
    assert.ok(searchWorkspace('Edited homepage ' + kind, {}, null, 10).results.some(hit => hit.id === id))
  }
  assert.deepEqual(stats(), beforeHomes)
  assert.equal(loadBoardCardPage('kanban-1', null, 30).rootCount, rootsBefore)
  assert.deepEqual(loadCardChildren('home-folder', null, 30).cards, [])
  for (const kind of ['directory', 'kanban'] as const) {
    const id = homeDocumentId(kind, kind === 'directory' ? 'home-folder' : 'kanban-1')
    const saved = loadNoteDocument(id)
    const task = cardFixture({ id: 'todo-' + kind, title: 'First', content: 'Details', sourceNoteId: id,
      sourceNoteBlockId: 'block-' + kind, parentId: kind === 'directory' ? 'home-folder' : null })
    const doc = saved.document
    doc.blocks.push({ id: 'block-' + kind, type: 'task_list_item', props: { boundTaskId: task.id },
      children: [{ id: 'text-' + kind, type: 'paragraph', content: [
        { type: 'text', text: 'First', marks: [{ type: 'bold' }] },
        { type: 'math_inline', latex: 'x' }, { type: 'text', text: ' | Details' }
      ] }] })
    saveNoteBlockDocument(id, { document: doc, expectedRevision: saved.revision, ...projectNoteBlockDocument(doc), createdBoundTasks: [task] })
    const result = await fetch(`http://${address}/v1/cards/${task.id}`, {
      method: 'PATCH', headers, body: JSON.stringify({ commandId: 'rename-' + kind, expectedRecordVersion: 1, payload: { title: 'Other' } })
    })
    assert.equal(result.status, 200, await result.text())
    const primary = () => loadNoteDocument(id).document.blocks[1].children![0].content!
    assert.deepEqual(primary()[0], { type: 'text', text: 'Other', marks: [{ type: 'bold' }] })
    patchCard(task.id, { title: 'Final' }, 2)
    assert.deepEqual(primary(), [{ type: 'text', text: 'Final', marks: [{ type: 'bold' }] },
      { type: 'math_inline', latex: 'x' }, { type: 'text', text: ' | Details' }])
    const current = loadNoteDocument(id)
    const child = cardFixture({ id: 'nested-' + kind, title: 'Child', content: 'Child',
      sourceNoteId: id, sourceNoteBlockId: 'child-' + kind, parentId: task.parentId })
    current.document.blocks[1].children!.push({ id: 'children-' + kind, type: 'task_list', children: [{
      id: child.sourceNoteBlockId!, type: 'task_list_item', props: { boundTaskId: child.id },
      children: [{ id: 'child-text-' + kind, type: 'paragraph', content: [{ type: 'text', text: 'Child' }] }]
    }] })
    const nested = await fetch(`http://${address}/v1/notes/${encodeURIComponent(id)}/document`, {
      method: 'PUT', headers, body: JSON.stringify({ commandId: 'nested-' + kind, expectedRevision: current.revision,
        document: current.document, createdBoundTasks: [child] })
    })
    assert.equal(nested.status, 200, await nested.text())
    assert.equal(loadCardChildren(task.id, null, 30).cards[0]?.id, child.id)
  }
  const importedId = 'mobile-import'
  const importedDocument = {
    version: 1, documentId: importedId, blocks: [
      { type: 'heading', id: 'mobile-heading', props: { level: 2 }, content: [{ type: 'text', text: 'From iOS' }] },
      { type: 'paragraph', id: 'mobile-line', content: [
        { type: 'image', id: 'mobile-image', props: { src: 'yishankanban-attachment://image/' + imageName, alt: 'Photo' } },
        { type: 'entity_reference', targetType: 'note_block', targetId: 'untouched', label: 'Original' }
      ] },
      { type: 'task_list_item', id: 'mobile-todo', content: [{ type: 'text', text: 'Imported task｜body' }] }
    ]
  }
  const importRequest = JSON.stringify({
    commandId: 'mobile-markdown-import', payload: {
      cards: { creates: [], patches: [] },
      outline: { boardId: 'kanban-1', entries: [{ id: importedId, title: 'Imported', text: '' }],
        documents: { [importedId]: importedDocument } }
    }
  })
  let boundVersions: Record<string, number> = {}
  for (let attempt = 0; attempt < 2; attempt++) {
    const receipt = await fetch('http://' + address + '/v1/workspace/mutations', { method: 'POST', headers, body: importRequest })
    assert.equal(receipt.status, 200, await receipt.clone().text())
    boundVersions = (await receipt.json()).data.boundVersions
    assert.equal(Object.keys(boundVersions).length, 1)
  }
  const [boundId] = Object.keys(boundVersions)
  let expectedVersion = 1
  for (const restore of [false, true]) {
    const patch = restore ? { lifecycleStatus: 'normal' } : { status: 'deleted' }
    const receipt = await fetch('http://' + address + '/v1/workspace/mutations', {
      method: 'POST', headers, body: JSON.stringify({ commandId: restore ? 'mobile-redo' : 'mobile-undo',
        payload: { cards: { creates: [], createdNoteRevision: 1, boundVersions,
          patches: [{ cardId: importedId, expectedVersion, patch }] } } })
    })
    assert.equal(receipt.status, 200, await receipt.clone().text())
    const saved = (await receipt.json()).data
    assert.equal(saved.cards[0].lifecycleStatus, restore ? 'normal' : 'deleted')
    assert.equal(saved.boundVersions[boundId], boundVersions[boundId] + 1)
    expectedVersion = saved.cards[0].recordVersion
    boundVersions = saved.boundVersions
  }
  assert.equal(loadNoteDocument(importedId).revision, 1)
  for (const status of ['done', 'in_progress']) {
    const receipt = await fetch('http://' + address + '/v1/workspace/mutations', {
      method: 'POST', headers, body: JSON.stringify({ commandId: 'mobile-bound-' + status,
        payload: { cards: { creates: [], requireLeafTasks: false, patches: [{
          cardId: boundId, expectedVersion: boundVersions[boundId],
          patch: { status, executionStatus: status, lifecycleStatus: 'normal', statusChangedAt: new Date().toISOString() }
        }] } } })
    })
    assert.equal(receipt.status, 200, await receipt.clone().text())
    const saved = (await receipt.json()).data
    boundVersions[boundId] = saved.cards[0].recordVersion
    const todo = loadNoteDocument(importedId).document.blocks[2]
    assert.equal(todo.props?.checked, status === 'done')
    assert.equal(todo.props?.boundTaskId, boundId)
  }
  const mobile = loadNoteDocument(importedId)
  assert.equal(mobile.revision, 3)
  assert.equal(mobile.document.blocks[2].props?.boundTaskId, boundId)
  assert.deepEqual(mobile.document.blocks[1], importedDocument.blocks[1])
  mobile.document.blocks[0].content = [{ type: 'text', text: 'Edited on Mac' }]
  saveNoteBlockDocument(importedId, { document: mobile.document, expectedRevision: mobile.revision,
    ...projectNoteBlockDocument(mobile.document) })
  const returned = await fetch('http://' + address + '/v1/notes/' + importedId + '/document', { headers })
  assert.equal(returned.status, 200)
  const fromMac = (await returned.json()).data.document
  assert.equal(fromMac.blocks[0].content[0].text, 'Edited on Mac')
  assert.deepEqual(fromMac.blocks[1], importedDocument.blocks[1])
  closeStorage()

  child.kill('SIGTERM')
  await new Promise<void>((resolveExit) => child?.once('exit', () => resolveExit()))
  child = null
  process.stdout.write('Kernel write compatibility checks passed.\n')
}

main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(() => {
  child?.kill('SIGTERM')
  closeStorage()
  rmSync(directory, { recursive: true, force: true })
})
