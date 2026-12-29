import { noteSnapshot } from './noteSnapshotFixture'
import assert from 'node:assert/strict'
import test from 'node:test'
import type { ElectronApi } from '../../src/shared/types'
import { workspaceRepository as repo, resetWorkspaceWriteCache, captureWorkspaceGuard, registerNoteDraft, prepareNoteDeletion } from '../../src/renderer/src/platform/electronWorkspaceRepository'
import { cardFixture } from './cardFixture'

function deferred() {
  let release!: () => void
  const promise = new Promise<void>(resolve => { release = resolve })
  return { promise, release }
}

test('patch, move, batch and delete wait only for overlapping entities', async () => {
  const previous = globalThis.window
  const events: string[] = []
  const patch = deferred()
  const move = deferred()
  const card = (id: string, recordVersion: number) => cardFixture({ id, recordVersion })
  globalThis.window = Object.assign(new EventTarget(), { api: {
    patchCard: async (id: string, _: unknown, version: number) => {
      events.push(id + version)
      if (id === 'a' && version === 1) await patch.promise
      return { status: 'applied', card: card(id, version+1) }
    },
    saveCardPositions: async () => { events.push('move'); await move.promise; return true },
    loadCardEntities: async () => [card('a',3), card('b',2)],
    applyCardMutationBatch: async () => {
      events.push('batch')
      return {cards:[card('b',3), card('c',2)], deletedIds:[], sourceNoteRevisions:[]}
    },
    deleteCards: async () => { events.push('delete'); return true }
  } as unknown as ElectronApi }) as unknown as Window & typeof globalThis
  try {
    resetWorkspaceWriteCache()
    const first = repo.patchCard('a',{title:'first'},1)
    const positions = repo.saveCardPositions(['a','b'].map(id => ({id,boardId:'k',parentId:null,sort:1})))
    const batch = repo.applyCardMutationBatch({creates:[],patches:['b','c'].map(cardId => ({cardId,patch:{flagged:true}}))})
    const last = repo.patchCard('a',{title:'last'},1)
    const deletion = repo.deleteCards(['b'])
    await repo.patchCard('z',{title:'free'},1)
    const early = [...events]
    patch.release()
    await first
    move.release()
    await Promise.all([positions,batch,last,deletion])
    await repo.flushPendingWrites()
    assert.deepEqual(early,['a1','z1'])
    assert.ok(events.indexOf('move') < events.indexOf('batch'))
    assert.ok(events.indexOf('batch') < events.indexOf('delete'))
    assert.ok(events.includes('a3'))
    const old = captureWorkspaceGuard()
    resetWorkspaceWriteCache()
    resetWorkspaceWriteCache()
    assert.equal(old(),false)
  } finally {
    resetWorkspaceWriteCache()
    globalThis.window = previous
  }
})

test('only the same editor can advance a queued draft after a successful save', async () => {
  const previous = globalThis.window
  let revision = 4
  const attempts: number[] = []
  globalThis.window = Object.assign(new EventTarget(), { api: {
    saveNoteBlockDocument: async (noteId: string, input: { expectedRevision: number }) => {
      attempts.push(input.expectedRevision)
      if (input.expectedRevision !== revision) throw Error('conflict')
      return {noteId, revision:++revision, note:noteSnapshot(noteId,revision)}
    }
  } as unknown as ElectronApi }) as unknown as Window & typeof globalThis
  try {
    resetWorkspaceWriteCache()
    const first = {}, duplicate = {}
    const draft = { document:{version:1 as const,documentId:'n',blocks:[]}, markdownProjection:'', plainTextProjection:'', expectedRevision:4 }
    const save = repo.saveNoteBlockDocument
    await Promise.all([save('n',draft,first),save('n',draft,first)])
    await assert.rejects(save('n',draft,duplicate))
    await assert.rejects(repo.flushPendingWrites())
    await save('n',{...draft,expectedRevision:6},duplicate)
    await repo.flushPendingWrites()
    assert.deepEqual(attempts,[4,5,4,6])
  } finally {
    resetWorkspaceWriteCache()
    globalThis.window = previous
  }
})

test('batch completion reads each result a bounded number of times', async () => {
  const previous = globalThis.window
  let reads = 0
  const cards = Array.from({length: 200}, (_, index) => {
    const card = cardFixture()
    Object.defineProperty(card, 'id', { get() { reads++; return String(index) } })
    return card
  })
  globalThis.window = Object.assign(new EventTarget(), { api: {
    applyCardMutationBatch: async () => ({ cards, deletedIds:[], sourceNoteRevisions:[] })
  } as unknown as ElectronApi }) as unknown as Window & typeof globalThis
  try {
    resetWorkspaceWriteCache()
    await repo.applyCardMutationBatch({creates:[], patches:cards.map((_,i) => ({cardId:String(i),patch:{flagged:true}}))})
    assert.ok(reads <= cards.length * 5, 'batch completion must stay linear')
  } finally {
    resetWorkspaceWriteCache()
    globalThis.window = previous
  }
})

test('a conflict cannot clear a failed field or authorize the next stale write', async () => {
  const previous = globalThis.window
  const versions: number[] = []
  globalThis.window = Object.assign(new EventTarget(), { api: {
    patchCard: async (id: string, _: unknown, version: number) => {
      versions.push(version)
      return { status: version === 5 ? 'applied' : 'conflict', card: cardFixture({ id, recordVersion: 5 }) }
    }
  } as unknown as ElectronApi }) as unknown as Window & typeof globalThis
  try {
    resetWorkspaceWriteCache()
    await Promise.all([repo.patchCard('a',{title:'x'},2),repo.patchCard('a',{title:'y'},2)])
    await assert.rejects(repo.flushPendingWrites())
    await repo.patchCard('a',{title:'confirmed'},5)
    await repo.flushPendingWrites()
    assert.deepEqual(versions,[2,2,5])
  } finally {
    resetWorkspaceWriteCache()
    globalThis.window = previous
  }
})

test('note deletion follows local autosave but keeps the version check for external edits', async () => {
  const previous = globalThis.window
  const pending = deferred()
  const versions: number[] = []
  const note = (recordVersion: number) => cardFixture({ id: 'n', cardType: 'note', kind: 'note', recordVersion })
  globalThis.window = Object.assign(new EventTarget(), { api: {
    saveNoteBlockDocument: async () => {
      await pending.promise
      return { noteId: 'n', revision: 5, note: noteSnapshot('n',171) }
    },
    patchCard: async (_id: string, _patch: unknown, version: number) => {
      versions.push(version)
      return { status: 'conflict', card: note(172) }
    }
  } as unknown as ElectronApi }) as unknown as Window & typeof globalThis
  try {
    resetWorkspaceWriteCache()
    const save = repo.saveNoteBlockDocument('n', {
      document: { version: 1, documentId: 'n', blocks: [] }, markdownProjection: '', plainTextProjection: '', expectedRevision: 4
    })
    const deletion = repo.patchCard('n', { status: 'deleted', lifecycleStatus: 'deleted' }, 170)
    pending.release()
    await save
    assert.equal((await deletion).status, 'conflict')
    // A body acknowledgement may include metadata from another editor.
    // Its newer version cannot authorize deleting a title we have not seen.
    assert.deepEqual(versions, [170])
  } finally {
    resetWorkspaceWriteCache()
    globalThis.window = previous
  }
})

test('delete checks the target draft, failed writes after unmount and changes during flush', async () => {
  const previous = globalThis.window
  let failed = true
  globalThis.window = Object.assign(new EventTarget(), { api: {
    saveNoteBlockDocument: async (noteId: string) => {
      if (failed) throw Error('disk full')
      return { noteId, revision: 1, note: noteSnapshot(noteId,1) }
    }
  } as unknown as ElectronApi }) as unknown as Window & typeof globalThis
  const input = { document: { version: 1 as const, documentId: 'n', blocks: [] }, markdownProjection: '', plainTextProjection: '', expectedRevision: 0 }
  try {
    resetWorkspaceWriteCache()
    const unregister = registerNoteDraft('n', { flush: async () => { await repo.saveNoteBlockDocument('n', input) }, ready: () => true })
    await assert.rejects(prepareNoteDeletion('n'))
    unregister()
    await assert.rejects(prepareNoteDeletion('n'))
    await prepareNoteDeletion('unrelated')
    failed = false
    await repo.saveNoteBlockDocument('n', input)
    await prepareNoteDeletion('n')
    registerNoteDraft('n', { flush: async () => {}, ready: () => false })
    await assert.rejects(prepareNoteDeletion('n'))
    const pending = prepareNoteDeletion('n')
    resetWorkspaceWriteCache()
    await assert.rejects(pending)
    await prepareNoteDeletion('n')
  } finally {
    resetWorkspaceWriteCache()
    globalThis.window = previous
  }
})
