import assert from 'node:assert/strict'
import test from 'node:test'
import { WriteBarrier } from '../../src/application/workspace/WriteBarrier'
import { CloseHandshake } from '../../src/application/workspace/CloseHandshake'
import { captureWorkspaceGuard, resetWorkspaceWriteCache, workspaceRepository } from '../../src/renderer/src/platform/electronWorkspaceRepository'
import type { ElectronApi } from '../../src/shared/types'
import { cardFixture } from './cardFixture'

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
        card: cardFixture({ id: noteId, kind: 'note', cardType: 'note', recordVersion: revision })
      }
    }
  } as unknown as ElectronApi }) as unknown as Window & typeof globalThis
  const input = {
    document: { version: 1 as const, documentId: 'note-1', blocks: [] },
    markdownProjection: '', plainTextProjection: '', expectedRevision: 4
  }
  try {
    resetWorkspaceWriteCache()
    await workspaceRepository.saveNoteBlockDocument('note-1', input)
    // Let finalizers remove the settled tail. The revision cache must remain
    // authoritative for a later autosave built by an older editor render.
    await Promise.resolve()
    await workspaceRepository.saveNoteBlockDocument('note-1', input)
    assert.deepEqual(expectedRevisions, [4, 5])
  } finally {
    resetWorkspaceWriteCache()
    globalThis.window = previousWindow
  }
})
