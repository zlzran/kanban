import assert from 'node:assert/strict'
import test from 'node:test'
import { loadBoundTasks, updateBoundTask } from '../../src/renderer/src/operations/noteBoundTasks'
import { WriteBarrier } from '../../src/application/workspace/WriteBarrier'
import { CloseHandshake } from '../../src/application/workspace/CloseHandshake'
import { captureWorkspaceGuard, resetWorkspaceWriteCache, workspaceRepository } from '../../src/renderer/src/platform/electronWorkspaceRepository'
import type { ElectronApi } from '../../src/shared/types'
import { cardFixture } from './cardFixture'
import { noteSnapshot } from './noteSnapshotFixture'

test('write drain remembers an already settled failure until the same entity saves successfully', async () => {
  const barrier = new WriteBarrier()
  await assert.rejects(barrier.track(Promise.reject(new Error('disk full')), 'note:1'))
  await assert.rejects(barrier.drain())
  await barrier.track(Promise.resolve(true), 'note:2')
  await assert.rejects(barrier.drain())
  await barrier.track(Promise.resolve(true), 'note:1')
  await barrier.drain()
})

test('write drain includes writes submitted while another write is pending', async () => {
  const barrier = new WriteBarrier()
  let resolve!: () => void
  barrier.track(new Promise<void>((done) => { resolve = done }))
  const drain = barrier.drain()
  const second = barrier.track(Promise.reject(new Error('second failed')))
  await assert.rejects(second)
  resolve()
  await assert.rejects(drain)
})

test('cancelled close acknowledgements cannot close a later attempt', () => {
  const close = new CloseHandshake()
  const old = close.begin()
  assert.equal(close.approved, false)
  close.cancel()
  assert.equal(close.complete(old), false)
  const current = close.begin()
  assert.equal(close.complete(old), false)
  assert.equal(close.complete(current), true)
})

test('a combined retry clears a single failed field, but unrelated saves do not', async () => {
  const barrier = new WriteBarrier()
  await assert.rejects(barrier.trackFields(Promise.reject(new Error('disk')), 'card:1', ['title']))
  await barrier.trackFields(Promise.resolve(true), 'card:2', ['title', 'content'])
  await assert.rejects(barrier.drain())
  await barrier.trackFields(Promise.resolve(true), 'card:1', ['title', 'content'])
  await barrier.drain()
})

test('separate retries clear only their fields of a failed combined patch', async () => {
  const barrier = new WriteBarrier()
  await assert.rejects(barrier.trackFields(Promise.reject(new Error('disk')), 'card:1', ['title', 'content']))
  await barrier.trackFields(Promise.resolve(true), 'card:1', ['title'])
  await assert.rejects(barrier.drain())
  await barrier.trackFields(Promise.resolve(true), 'card:1', ['content'])
  await barrier.drain()
})

test('late results from superseded writes cannot clear newer field failures', async () => {
  const barrier = new WriteBarrier()
  let finishOld!: () => void
  barrier.trackFields(new Promise<void>((resolve) => { finishOld = resolve }), 'card:1', ['title', 'content'])
  await assert.rejects(barrier.trackFields(Promise.reject(new Error('new failure')), 'card:1', ['title']))
  finishOld()
  await assert.rejects(barrier.drain())
  await barrier.trackFields(Promise.resolve(true), 'card:1', ['title'])
  await barrier.drain()
})

test('workspace switches discard cached versions and ignore late old-workspace refreshes', async () => {
  const versions: Array<number | undefined> = []
  let rendererMutationEvents = 0
  let databaseVersion = 10
  let rejectNext = false
  let resolveOldRead!: (cards: ReturnType<typeof cardFixture>[]) => void
  const events = new EventTarget()
  events.addEventListener('yishankanban:card-mutated', () => { rendererMutationEvents += 1 })
  const previousWindow = globalThis.window
  globalThis.window = Object.assign(events, { api: {
    patchCard: async (_id: string, _patch: unknown, version?: number) => {
      if (rejectNext) { rejectNext = false; throw new Error('Injected failure') }
      versions.push(version)
      return { card: cardFixture({ recordVersion: ++databaseVersion }) }
    },
    saveCardPositions: async () => true,
    loadCardEntities: () => new Promise<ReturnType<typeof cardFixture>[]>((resolve) => { resolveOldRead = resolve })
  } as unknown as ElectronApi }) as unknown as Window & typeof globalThis
  try {
    resetWorkspaceWriteCache()
    const isOriginalWorkspace = captureWorkspaceGuard()
    assert.equal(isOriginalWorkspace(), true)
    await workspaceRepository.patchCard('card-1', { title: 'first' }, 10)
    await workspaceRepository.patchCard('card-1', { title: 'second' }, 10)
    await workspaceRepository.saveCardPositions([{ id: 'card-1', boardId: 'kanban-1', parentId: null, sort: 2 }])
    await workspaceRepository.flushPendingWrites()
    resetWorkspaceWriteCache()
    assert.equal(isOriginalWorkspace(), false)
    assert.equal(captureWorkspaceGuard()(), true)
    databaseVersion = 1
    resolveOldRead([cardFixture({ recordVersion: 99 })])
    await Promise.resolve()
    await workspaceRepository.patchCard('card-1', { title: 'backup' }, 1)
    assert.deepEqual(versions, [10, 11, 1])
    rejectNext = true
    await assert.rejects(workspaceRepository.patchCard('card-1', { title: 'unsaved' }, 2))
    await assert.rejects(workspaceRepository.flushPendingWrites())
    await workspaceRepository.patchCard('card-1', { flagged: true }, 2)
    await assert.rejects(workspaceRepository.flushPendingWrites())
    await workspaceRepository.patchCard('card-1', { title: 'saved retry', content: 'combined retry' }, 2)
    await workspaceRepository.flushPendingWrites()
    assert.equal(rendererMutationEvents, 0, 'the renderer adapter must not publish a second mutation bus')
  } finally {
    resetWorkspaceWriteCache()
    globalThis.window = previousWindow
  }
})

test('note bindings batch unique ordinary tasks and discard partial results on workspace changes', async () => {
  const previousWindow = globalThis.window
  const calls: number[] = []
  const note = cardFixture({ id: 'note', cardType: 'note', kind: 'note' })
  const ids = Array.from({ length: 501 }, (_, i) => String(i))
  let switchOnLastBatch = false
  globalThis.window = Object.assign(new EventTarget(), { api: {
    loadCardEntities: async (batch: string[]) => {
      calls.push(batch.length)
      if (switchOnLastBatch && batch.includes('500')) resetWorkspaceWriteCache()
      return batch.map(id => id === note.id ? note : cardFixture({ id, cardType: 'task' }))
    }
  } }) as unknown as Window & typeof globalThis
  try {
    const tasks = await loadBoundTasks([...ids, 'note', '0'])
    assert.deepEqual(calls, [500, 2])
    assert.deepEqual(tasks.map(task => task.id), ids)
    await assert.rejects(updateBoundTask(note, { checked: true, reopenStatus: 'staged' }), /Invalid task binding/)
    switchOnLastBatch = true
    assert.deepEqual(await loadBoundTasks(ids), [])
  } finally {
    globalThis.window = previousWindow
  }
})

test('note saves retain the latest committed revision after the active tail settles', async () => {
  const expectedRevisions: Array<number | undefined> = []
  let databaseRevision = 4
  const events = new EventTarget()
  const previousWindow = globalThis.window
  globalThis.window = Object.assign(events, { api: {
    saveNoteBlockDocument: async (noteId: string, input: { expectedRevision?: number; document: unknown }) => {
      expectedRevisions.push(input.expectedRevision)
      const revision = ++databaseRevision
      return {
        noteId, format: 'blocks_v1' as const, schemaVersion: 1 as const, document: input.document,
        markdownProjection: '', plainTextProjection: '', revision, updatedAt: new Date().toISOString(),
        note: noteSnapshot(noteId, revision)
      }
    }
  } as unknown as ElectronApi }) as unknown as Window & typeof globalThis
  const input = {
    document: { version: 1 as const, documentId: 'note-1', blocks: [] },
    markdownProjection: '', plainTextProjection: '', expectedRevision: 4
  }
  try {
    resetWorkspaceWriteCache()
    const session = {}
    await workspaceRepository.saveNoteBlockDocument('note-1', input, session)
    // Let finalizers remove the settled tail. The revision cache must remain
    // authoritative for a later autosave built by an older editor render.
    await Promise.resolve()
    await workspaceRepository.saveNoteBlockDocument('note-1', input, session)
    await workspaceRepository.saveNoteBlockDocument('note-1', input)
    assert.deepEqual(expectedRevisions, [4, 5, 4])
  } finally {
    resetWorkspaceWriteCache()
    globalThis.window = previousWindow
  }
})

test('reminder retries only wait for their endpoint and retain other failures on close', async () => {
  const barrier = new WriteBarrier()
  await assert.rejects(barrier.track(Promise.reject(new Error('retry')), 'reminders:a'))
  await assert.rejects(barrier.trackFields(Promise.reject(new Error('schedule')), 'card:b', ['dueAt']))
  await barrier.waitForFields('card:a', ['dueAt'])
  await barrier.waitForFields('card:b', ['availableAt'])
  await assert.rejects(barrier.waitForFields('card:b', ['dueAt']))
  await barrier.track(Promise.resolve(true), 'reminders:a')
  await assert.rejects(barrier.drain())
  let finish!: () => void
  const write = barrier.trackFields(new Promise<void>((resolve) => { finish = resolve }), 'card:b', ['dueAt'])
  let ready = false
  const wait = barrier.waitForFields('card:b', ['dueAt']).then(() => { ready = true })
  await Promise.resolve()
  assert.equal(ready, false)
  finish()
  await Promise.all([write, wait])
  assert.equal(ready, true)
  await barrier.drain()
})

test('one failed editor cannot be acknowledged by a second editor or an unrelated discard', async () => {
  const { NoteWriteSessions } = await import('../../src/application/workspace/NoteWriteSessions')
  const barrier = new WriteBarrier()
  const sessions = new NoteWriteSessions(barrier)
  const first = {}, second = {}
  await assert.rejects(sessions.track('n', first, Promise.reject(Error('offline'))))
  await sessions.track('n', second, Promise.resolve(1))
  sessions.discard('n', second)
  await assert.rejects(sessions.wait('n'))
  await assert.rejects(barrier.drain())
  const retry = sessions.track('n', first, Promise.resolve(2))
  assert.throws(() => sessions.discard('n', first))
  await retry
  await sessions.wait('n')
  await barrier.drain()
  await assert.rejects(sessions.track('n', first, Promise.reject(Error('conflict'))))
  sessions.discard('n', first)
  await barrier.drain()
})

test('only locally committed note metadata advances a queued command version', async () => {
  const previousWindow = globalThis.window
  const versions: number[] = []
  const note = noteSnapshot('n', 30)
  globalThis.window = Object.assign(new EventTarget(), { api: {
    updateNoteMetadata: async (_id: string, _command: unknown, version: number) => {
      versions.push(version)
      return { status: 'applied', note: { ...note, metadataVersion: version + 1 }, fields: ['title'], affectedSourceTaskIds: [] }
    },
    saveNoteBlockDocument: async () => ({ noteId: 'n', note, revision: 9 })
  } as unknown as ElectronApi }) as unknown as Window & typeof globalThis
  try {
    resetWorkspaceWriteCache()
    const rename = (title: string) => workspaceRepository.updateNoteMetadata('n', { action: 'rename', title }, 5)
    await Promise.all([rename('one'), rename('two')])
    await workspaceRepository.saveNoteBlockDocument('n', {
      document: { version: 1, documentId: 'n', blocks: [{ id: 'p', type: 'paragraph' }] },
      markdownProjection: '', plainTextProjection: '', expectedRevision: 8
    })
    await rename('three')
    await workspaceRepository.flushPendingWrites()
    resetWorkspaceWriteCache()
    await rename('four')
    assert.deepEqual(versions, [5, 6, 7, 5])
  } finally {
    resetWorkspaceWriteCache()
    globalThis.window = previousWindow
  }
})
