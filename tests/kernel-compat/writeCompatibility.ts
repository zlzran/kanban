import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { loadNoteDocument } from '../../src/main/storage/reader'
import { saveNoteBlockDocument } from '../../src/main/storage/writer'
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
  mac.exec(`INSERT INTO cards(id,board_id,title,kind,card_type,status,execution_status,sort,created_at,updated_at)
    VALUES('note-a','kanban-1','Note','note','note','in_progress','in_progress',1,datetime('now'),datetime('now'))`)
  const imageName = 'a'.repeat(64) + '.png'
  const document = parseNoteBlockDocument({ version: 1, documentId: 'note-a', blocks: [
    { id: 'p', type: 'paragraph', metadata: { name: '正文' }, content: [
      { type: 'text', text: 'Mac' },
      { type: 'image', id: 'img', props: { src: 'yishankanban-attachment://image/' + imageName, alt: '截图', width: 280 },
        metadata: { name: '示例', aliases: ['别名', 'illustration'], memo: '备注' } }
    ] },
    { id: 'untouched', type: 'paragraph', content: [{ type: 'text', text: 'untouched' }] }
  ] })
  const saved = saveNoteBlockDocument('note-a', { document, ...projectNoteBlockDocument(document) })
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
  saveNoteBlockDocument('note-a', { document: loaded.document, expectedRevision: loaded.revision,
    ...projectNoteBlockDocument(loaded.document) })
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
