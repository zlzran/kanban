import { app } from 'electron'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { openDatabase } from '../src/main/storage/connection'
import { KernelWriteRuntime } from '../src/main/kernel/kernelWriteRuntime'
import { initializeSyncProviderStore, loadGlobalSyncProvider } from '../src/main/sync/providerConfigStore'
import { S3ObjectStore } from '../src/main/sync/s3ObjectStore'
import { ObjectStoreSyncTransport } from '../src/main/sync/objectStoreSyncTransport'
import { runSyncCycle } from '../src/application/sync/runSyncCycle'
import { cardFixture } from '../tests/contracts/cardFixture'

import { generatedTodoTaskId } from '../src/shared/utils/noteTaskBinding'

const notesOnly = process.argv.includes('--notes-only')
const syncEnabled = !process.argv.includes('--no-sync')
const backlog = process.argv.includes('--long') ? 4000 : 2000
const id = randomUUID()
const dir = mkdtempSync(join(tmpdir(), 'yishan-mixed-'))
const first = join(dir, 'a.sqlite'),
  second = join(dir, 'b.sqlite')
const clients: KernelWriteRuntime[] = []
const now = new Date().toISOString()
const started = performance.now()
function log(...args: unknown[]) {
  console.log(Math.round(performance.now() - started), ...args)
}
function runtime(file: string) {
  const client = new KernelWriteRuntime({
    executable: resolve('build/native/yishankanban-kernel'),
    getWorkspacePath: () => file,
    getHabitRecordVersion: () => null,
    getTagRecordVersion: () => null,
    getProjectRecordVersion: () => null,
    getKanbanRecordVersion: () => null,
    getCardMutationMetadata: () => null,
  })
  clients.push(client)
  return client
}
function seed() {
  const db = openDatabase(first)
  try {
    db.exec(
      "BEGIN; INSERT INTO projects(id,title,color,sort,created_at,updated_at) VALUES('p','P','',0,'2026-01-01','2026-01-01')",
    )
    const board = db.prepare(
      "INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at) VALUES(?,'p','K','',?,'2026-01-01','2026-01-01')",
    )
    const insert = db.prepare(
      "INSERT INTO cards(id,board_id,title,sort,created_at,updated_at) VALUES(?,?,'Synthetic',?,'2026-01-01','2026-01-01')",
    )
    for (let i = 0; i < (notesOnly ? 1 : 100); i++) {
      board.run('b' + i, i)
      for (let j = 0; j < (notesOnly ? 0 : 1000); j++) insert.run('c' + (i * 1000 + j), 'b' + i, j)
    }
    db.prepare(
      "UPDATE cards SET card_type='recurrence_rule',is_directory=1,repeat_enabled=1,repeat_interval=1,repeat_unit='minute',repeat_start=?,status='in_progress',execution_status='in_progress' WHERE id='c99000'",
    ).run(new Date(Date.parse(now) - backlog * 60000).toISOString())
    const set = db.prepare('INSERT OR REPLACE INTO metadata(key,value) VALUES(?,?)')
    set.run('workspace_sync_id', id)
    set.run('replica_id', randomUUID())
    set.run('sync_baseline_complete', now)
    db.exec('COMMIT')
    assert.equal(db.prepare('SELECT COUNT(*) n FROM workspace_items').get()?.n, notesOnly ? 0 : 100000)
  } finally {
    db.close()
  }
  copyFileSync(first, second)
  const peer = openDatabase(second)
  peer.prepare("UPDATE metadata SET value=? WHERE key='replica_id'").run(randomUUID())
  peer.close()
}
function stats(values: number[]) {
  const v = [...values].sort((a, b) => a - b)
  return {
    n: v.length,
    p95: +v[Math.ceil(v.length * 0.95) - 1]?.toFixed(2),
    max: +v[v.length - 1]?.toFixed(2),
  }
}
function card(key: string) {
  return cardFixture({ id: key, boardId: 'b0', title: key, sort: -1 })
}
async function main() {
  seed()
  log('seeded', notesOnly ? 0 : 100000)
  const a = runtime(first),
    b = runtime(second)
  const storeA = a.createSyncStore(),
    storeB = b.createSyncStore()
  const [ia, ib] = await Promise.all([storeA.identity(), storeB.identity()])
  assert(ia.workspaceId === id && ib.workspaceId === id && ia.replicaId !== ib.replicaId)
  const interrupt = process.argv.includes('--interrupt-manifest')
  const offline = new Error('Injected interruption before manifest')
  let interrupted = false
  let offlineOnce = false
  function beforePut(key: string) {
    if (offlineOnce && key.includes('/manifests/')) { offlineOnce = false; throw offline }
    if (interrupt && !interrupted && key.includes('/manifests/')) {
      interrupted = true
      throw offline
    }
  }
  let disconnected = false
  let interruptDownload = false
  async function afterGet(key: string, body: Uint8Array | null) {
    if (interruptDownload && key.includes('/changes/') && body) {
      interruptDownload = false
      throw offline
    }
    return body
  }
  let lostAck = false
  let requests = 0
  async function network() {
    if (!notesOnly) return
    if (disconnected) throw offline
    await wait([40, 120, 250][requests++ % 3])
  }
  function afterPut(key: string) {
    if (lostAck && key.includes('/manifests/')) {
      lostAck = false
      throw offline
    }
  }
  let s3: S3ObjectStore | undefined
  const owned = new Set<string>()
  let ta: ObjectStoreSyncTransport, tb: ObjectStoreSyncTransport
  if (process.argv.includes('--cloud')) {
    assert(syncEnabled)
    initializeSyncProviderStore(join(app.getPath('appData'), process.env.YISHAN_STRESS_PROFILE || '移山看板'))
    const config = await loadGlobalSyncProvider()
    assert(config && config.endpoint.startsWith('https://'))
    const prefix = [config.prefix, 'stress-' + id].filter(Boolean).join('/')
    const client = new S3ObjectStore({ ...config, prefix })
    s3 = client
    assert.equal((await client.list('yishankanban-sync')).keys.length, 0)
    const objects = {
      list: async (prefix: string, cursor?: string | null) => { await network(); return client.list(prefix, cursor) },
      get: async (key: string) => { await network(); return afterGet(key, await client.get(key)) },
      put: async (key: string, data: Uint8Array, options?: { ifNoneMatch?: '*' }) => {
        assert(key.startsWith('yishankanban-sync/'))
        await network()
        beforePut(key)
        await client.put(key, data, options)
        owned.add(key)
        afterPut(key)
      },
      delete: async () => {
        throw Error('Unexpected delete')
      },
    }
    ta = new ObjectStoreSyncTransport(objects, ia.replicaId)
    tb = new ObjectStoreSyncTransport(objects, ib.replicaId)
    log('isolated cloud session', id)
  } else {
    const files = new Map<string, Uint8Array>()
    const objects = {
      list: async (prefix: string) => ({
        keys: [...files.keys()].filter((k) => k.startsWith(prefix)).sort(),
        nextCursor: null,
      }),
      get: async (key: string) => { await network(); return afterGet(key, files.get(key) ?? null) },
      put: async (key: string, data: Uint8Array, options?: { ifNoneMatch?: '*' }) => {
        await network()
        beforePut(key)
        if (options?.ifNoneMatch) assert(!files.has(key))
        files.set(key, data)
        afterPut(key)
      },
      delete: async (key: string) => {
        files.delete(key)
      },
    }
    ta = new ObjectStoreSyncTransport(objects, ia.replicaId)
    tb = new ObjectStoreSyncTransport(objects, ib.replicaId)
  }
  try {
    if (notesOnly) {
      assert(syncEnabled)
      const note = 'ys-home-v1:kanban:b0'
      const taskId = generatedTodoTaskId('checkbox')
      const turn = async (peer: boolean) => {
        const result = await runSyncCycle(peer ? storeB : storeA, peer ? tb : ta, 100)
        log('sync', peer ? 'B' : 'A', result.pushed, result.applied, result.conflicts)
        assert.equal(result.deferred, 0)
      }
      const save = async (client: KernelWriteRuntime, left: string, right: string, todo: string, shared: string) => {
        const base = await client.loadNoteBlockDocument(note)
        const text = (value: string) => value ? [{ type: 'text' as const, text: value }] : []
        return client.saveNoteBlockDocument(note, {
          expectedRevision: base.revision, markdownProjection: '', plainTextProjection: '',
          createdBoundTasks: todo && !base.document.blocks.some(block => block.id === 'checkbox' && block.props?.boundTaskId)
            ? [{ ...card(taskId), title: todo, content: '', sourceNoteId: note, sourceNoteBlockId: 'checkbox' }] : [],
          document: { version: 1, documentId: note, blocks: [
            { id: 'left', type: 'paragraph', content: text(left) },
            { id: 'right', type: 'paragraph', content: text(right) },
            { id: 'shared', type: 'paragraph', content: text(shared) },
            { id: 'checkbox', type: 'task_list_item', props: { checked: false, ...(todo ? { boundTaskId: taskId, boundTaskTitle: todo, bindingState: 'active', reopenStatus: 'in_progress' } : {}) }, content: text(todo) },
          ] },
        })
      }
      await save(a, '', '', '', 'initial')
      await turn(false)
      interruptDownload = true
      await assert.rejects(turn(true), e => e === offline)
      assert(!interruptDownload)
      await turn(true)
      assert.match((await b.loadNoteBlockDocument(note)).plainTextProjection, /initial/)
      disconnected = true
      await Promise.all([save(a, 'left1', '', 'todoA', 'editA'), save(b, '', 'right1', 'todoB', 'editB')])
      await Promise.all([false, true].map(peer => assert.rejects(turn(peer), e => e === offline)))
      disconnected = false
      offlineOnce = true
      await assert.rejects(turn(false), e => e === offline)
      assert(!offlineOnce)
      await save(a, 'left2', '', 'todoA', 'editA')
      lostAck = true
      await assert.rejects(turn(true), e => e === offline)
      assert(!lostAck)
      for (let i = 0; i < 3; i++) await Promise.all([turn(false), turn(true)])
      // A genuine overlapping edit must remain available for explicit resolution.
      for (const client of [a,b]) {
        const page = await client.loadSyncConflicts(100)
        log('conflicts', page.items.map(item => item.entityId))
        assert(page.items.some(item => item.entityId === 'shared'))
        assert(!page.items.some(item => ['left','right'].includes(item.entityId)))
        for (const item of page.items) {
          await client.resolveSyncConflict(item.id, client === a ? 'keep_local' : 'use_remote')
        }
      }
      for (let i = 0; i < 2; i++) await Promise.all([turn(false), turn(true)])
      for (const client of [a,b]) assert.equal((await client.loadSyncConflicts(100)).total, 0)
      const docs = await Promise.all([a,b].map(client => client.loadNoteBlockDocument(note)))
      assert.deepEqual(docs[0].document, docs[1].document)
      for (const [index, path] of [first, second].entries()) {
        const doc = docs[index]
        assert.match(doc.plainTextProjection, /left2/)
        assert.match(doc.plainTextProjection, /right1/)
        const db = openDatabase(path)
        try {
          const tasks = db.prepare('SELECT id,title FROM cards WHERE source_note_id=?').all(note)
          assert.deepEqual(tasks.map(row => ({ ...row })), [{ id: taskId, title: doc.plainTextProjection.match(/todo[AB]/)?.[0] }])
          const own = index ? 'editB' : 'editA'
          assert(doc.plainTextProjection.includes(own) || db.prepare("SELECT 1 FROM note_versions WHERE note_id=? AND kind='protection' AND document_json LIKE ?").get(note, '%' + own + '%'))
        } finally { db.close() }
      }
      for (const store of [storeA,storeB]) assert.equal((await store.pending(100)).length, 0)
      log('converged, one task per replica')
      return
    }
    const writes: number[] = [],
      reads: number[] = [],
      batches: number[] = [],
      delays: number[] = []
    let total = 0,
      done = false
    const peerReads: number[] = []
    let syncing = true
    let writing = true
    // Start the workload as the first downloaded pack enters the durable inbox.
    // A slow network should not consume the entire backfill before application.
    let begin!: () => void
    const start = new Promise<void>(resolve => { begin = resolve })
    const stage = storeA.stageRemoteBatch.bind(storeA)
    storeA.stageRemoteBatch = batch => {
      if (batch.changes.length) begin()
      return stage(batch)
    }
    let overlappingPull = false
    let cycles = 0
    const cycle = async (side: 'a' | 'b') => {
      assert(++cycles <= 100)
      const result = await runSyncCycle(side === 'a' ? storeA : storeB, side === 'a' ? ta : tb, 500)
      if (side === 'a' && result.applied && !done) overlappingPull = true
      log('cycle', side, result.pushed, result.pulled, result.applied, result.conflicts, result.deferred)
      assert.equal(result.deferred + result.conflicts, 0)
      return result
    }
    if (syncEnabled) {
      await b.createTaskCards(Array.from({ length: 30 }, (_, i) => card('peer-' + i)))
      if (interrupt) {
        await assert.rejects(cycle('b'), error => error === offline)
        assert(interrupted)
        log('interrupted manifest, retrying')
      }
      await cycle('b')
    }
    const sync = async () => {
      if (!syncEnabled) return
      await cycle('a')
      assert(overlappingPull, 'expected a peer batch in the first cycle')
      // Include writes that arrived after the first claim, then drain both replicas.
      while (writing || !done) await wait(30)
      for (const side of ['a', 'b'] as const) {
        while ((await cycle(side)).hasMore) { /* bounded by the cycle limit */ }
      }
    }
    let last = performance.now()
    const heartbeat = setInterval(() => {
      const t = performance.now()
      delays.push(Math.max(0, t - last - 10))
      last = t
    }, 10)
    const backfill = async () => {
      try {
        await start
        for (let i = 0; i < 200; i++) {
          const t = performance.now()
          const count = await a.expandDueRecurrenceRules(now)
          batches.push(performance.now() - t)
          total += count
          if (i < 3 || !count || i % 10 === 0) log('backfill', i, count, total, Math.round(batches.at(-1)!))
          if (!count) break
        }
      } finally {
        done = true
      }
    }
    const foreground = async () => {
      await start
      for (let i = 0; i < 30 || (!done && i < 200); i++) {
        let start = performance.now()
        await a.mutateWorkspace({ cards: { creates: [card('local-' + i)], patches: [] } })
        writes.push(performance.now() - start)
        start = performance.now()
        const page = await a.loadBoardCardPage('b0', null, 30)
        assert(page.cards.length === 30)
        reads.push(performance.now() - start)
        await wait(25)
      }
    }
    const observePeer = async () => {
      while (syncEnabled && syncing) {
        const start = performance.now()
        assert.equal((await b.loadBoardCardPage('b0', null, 30)).cards.length, 30)
        peerReads.push(performance.now() - start)
        await wait(40)
      }
    }
    const results = await Promise.allSettled([
      sync().finally(() => {
        begin()
        syncing = false
      }),
      backfill(),
      foreground().finally(() => { writing = false }),
      observePeer(),
    ])
    clearInterval(heartbeat)
    log(
      'metrics',
      JSON.stringify({
        peerReads: stats(peerReads),
        writes: stats(writes),
        reads: stats(reads),
        backfill: stats(batches),
        heartbeat: stats(delays),
        total,
      }),
    )
    for (const result of results) if (result.status === 'rejected') throw result.reason
    assert.equal(total, backlog + 2)
    if (syncEnabled) assert(overlappingPull, 'peer changes must apply during backfill')
    const seconds = Number(process.argv.find(arg => arg.startsWith('--soak-seconds='))?.split('=')[1] ?? 0)
    assert(Number.isSafeInteger(seconds) && seconds >= 0)
    let rounds = 0
    if (seconds) {
      assert(syncEnabled && !s3, 'Continuous mode requires isolated in-memory sync')
      const interval = Number(process.argv.find(arg => arg.startsWith('--interval-ms='))?.split('=')[1] ?? 100)
      assert(Number.isSafeInteger(interval) && interval > 0 && interval <= 60000)
      let recoveries = 0
      const until = performance.now() + seconds * 1000
      let windowStart = performance.now()
      const samples: number[] = []
      while (performance.now() < until) {
        const start = performance.now()
        const writer = rounds % 2 ? a : b
        await writer.createTaskCards([card('local-soak-' + rounds)])
        const sides = rounds % 2 ? [[storeA, ta], [storeB, tb]] as const : [[storeB, tb], [storeA, ta]] as const
        if (interrupt && rounds % 5 === 0) {
          offlineOnce = true
          await assert.rejects(runSyncCycle(sides[0][0], sides[0][1], 500), error => error === offline)
          assert.equal((await sides[0][0].pending(500)).length, 1)
          recoveries++
        }
        for (const [store, transport] of sides) {
          const result = await runSyncCycle(store, transport, 500)
          assert.equal(result.conflicts + result.deferred, 0)
          assert.equal(result.pushed + result.applied, 1)
        }
        for (const reader of [a, b]) assert.equal((await reader.loadBoardCardPage('b0', null, 30)).cards.length, 30)
        samples.push(performance.now() - start)
        rounds++
        await wait(interval)
        if (performance.now() - windowStart >= 30000 || performance.now() >= until) {
          log('soak', rounds, 'recoveries', recoveries, JSON.stringify(stats(samples)), 'electronRSS', process.memoryUsage().rss)
          windowStart = performance.now()
          samples.length = 0
        }
      }
    }
    let snapshot: unknown
    for (const file of syncEnabled ? [first, second] : [first]) {
      const db = openDatabase(file)
      try {
        const row = db
          .prepare(
            "SELECT count(*) n, count(distinct trigger_at) slots FROM cards WHERE generated_by_rule_id='c99000'",
          )
          .get()!
        const n = db.prepare('SELECT count(*) n FROM workspace_items').get()!.n
        log('verified counts', n, row.n, row.slots)
        const changes = db
          .prepare(
            "SELECT id,board_id,parent_id,generated_by_rule_id,trigger_at,status,title FROM cards WHERE generated_by_rule_id='c99000' OR id GLOB 'local-*' OR id GLOB 'peer-*' ORDER BY id",
          )
          .all()
        assert.equal(changes.length, total + writes.length + rounds + (syncEnabled ? 30 : 0))
        if (snapshot) assert.deepEqual(changes, snapshot)
        snapshot = changes
        assert.equal(row.n, total)
        assert.equal(row.slots, total)
        assert.equal(n, 100000 + total + writes.length + rounds + (syncEnabled ? 30 : 0))
        if (syncEnabled) {
          assert.equal(db.prepare('SELECT count(*) n FROM sync_outbox WHERE synced_at IS NULL').get()!.n, 0)
          assert.equal(
            db
              .prepare(
                'SELECT count(*) n FROM sync_inbox WHERE applied_at IS NULL OR apply_error IS NOT NULL',
              )
              .get()!.n,
            0,
          )
        }
        assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0)
        assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok')
      } finally {
        db.close()
      }
    }
  } finally {
    if (s3) {
      const cleanup = await Promise.allSettled([...owned].map((key) => s3!.delete(key)))
      assert(cleanup.every((r) => r.status === 'fulfilled'))
      assert.equal((await s3.list('yishankanban-sync')).keys.length, 0)
      s3.destroy()
      log('cleaned', owned.size)
    }
  }
}
app.setPath('userData', dir)
app.setName('Yishan Kanban')
app
  .whenReady()
  .then(main)
  .then(() => log('PASS'))
  .catch((e) => {
    console.error(
      'FAIL',
      notesOnly && !process.argv.includes('--cloud') ? e.stack : e.name,
      e.code,
      e.$metadata?.httpStatusCode,
      syncEnabled ? e.stack?.split('\n').find((s: string) => s.includes('stress-mixed')) : e.stack,
    )
    process.exitCode = 1
  })
  .finally(async () => {
    await Promise.all(clients.map((c) => c.dispose()))
    rmSync(dir, { recursive: true, force: true })
    app.exit(process.exitCode ? 1 : 0)
  })
