import { SyncSignal } from '../../src/main/sync/syncSignal'
import { DatabaseSync } from 'node:sqlite'
import { loadPendingSyncOperations } from '../../src/main/storage/syncOutbox'
import test from 'node:test'
import assert from 'node:assert/strict'
import { BackgroundSync } from '../../src/main/sync/backgroundSync'
import type { LocalSyncStore, SyncTransport } from '../../src/application/ports/SyncTransport'

test('hidden workspace retries offline pulls and coalesces wake events without focus', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100000 })
  let calls = 0
  const scheduler = new BackgroundSync({
    foregroundGraceMs: 300,
    createStore: () => ({
      identity: async () => ({ workspaceId: 'shared', replicaId: 'mac' }),
      applyStaged: async () => ({ changes: [], applied: 0, conflicts: 0, remaining: false }),
      pending: async () => [], cursor: async () => null, recordRuntimeError: async () => {}
    } as unknown as LocalSyncStore)
  })
  try {
    scheduler.noteBackgroundTransition()
    scheduler.install({ pull: async () => {
      calls++
      if (calls < 3) throw Error('offline')
      return { changes: [], nextCursor: null, hasMore: false }
    } } as unknown as SyncTransport)
    const step = async (ms: number) => {
      t.mock.timers.tick(ms)
      await new Promise<void>(resolve => setImmediate(resolve))
    }
    await step(5000)
    assert.equal(calls, 1)
    await step(15000)
    assert.equal(calls, 2)
    t.mock.timers.setTime(Date.now() + 3600000)
    for (let i = 0; i < 10; i++) scheduler.noteSystemResume()
    await step(299)
    assert.equal(calls, 2)
    await step(1)
    assert.equal(calls, 3)
    scheduler.uninstall()
    scheduler.noteSystemResume()
    await step(60000)
    assert.equal(calls, 3)
  } finally { scheduler.uninstall() }
})

test('project creation precedes its inbox even when a fractional timestamp loses trailing zeros', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(`CREATE TABLE sync_outbox(operation_id,entity_type,entity_id,operation,payload_json,base_revision,entity_version,device_id,retry_count,created_at,synced_at,next_attempt_at);
      INSERT INTO sync_outbox VALUES
      ('b','board','b','upsert','{}',0,1,'local',0,'2026-01-01T00:00:00.123001Z',NULL,NULL),
      ('p','project','p','upsert','{}',0,1,'local',0,'2026-01-01T00:00:00.123Z',NULL,NULL),
      ('a','card','a','upsert','{}',0,1,'local',0,'2026-01-01T00:00:01Z',NULL,NULL);`)
    for (const limit of [1, 2, 3]) {
      assert.deepEqual(loadPendingSyncOperations(db, limit).map(item => item.entityId), ['p', 'b', 'a'].slice(0, limit))
    }
  } finally {
    db.close()
  }
})

test('opening and foreground sync show success even with no changes, later polling stays quiet', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100000 })
  const states: string[] = []
  let calls = 0
  const scheduler = new BackgroundSync({
    foregroundGraceMs: 300, onStateChanged: state => states.push(state),
    createStore: () => ({ recordRuntimeError: async () => {} } as unknown as LocalSyncStore)
  })
  const step = async (ms: number) => {
    t.mock.timers.tick(ms)
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  try {
    scheduler.install(async () => { calls++; return { changes: [], hasMore: false } })
    await step(0)
    assert.equal(calls, 1)
    assert.deepEqual(states, ['syncing', 'success'])
    await step(15000)
    assert.equal(calls, 2)
    assert.equal(states.length, 2)
    scheduler.noteBackgroundTransition()
    scheduler.noteForegroundTransition()
    await step(300)
    assert.equal(calls, 3)
    assert.deepEqual(states, ['syncing', 'success', 'syncing', 'success'])
    scheduler.uninstall()
    assert.equal(scheduler.currentState(), 'idle')
  } finally { scheduler.uninstall() }
})

test('switching workspaces ignores the old pull and starts the newly enabled workspace', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100000 })
  const states: string[] = []
  const scheduler = new BackgroundSync({
    onStateChanged: state => states.push(state),
    createStore: () => ({ recordRuntimeError: async () => {} } as unknown as LocalSyncStore)
  })
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  try {
    scheduler.install(async () => { await pending; return { changes: [], hasMore: false } })
    t.mock.timers.tick(0)
    scheduler.uninstall()
    scheduler.install(async () => ({ changes: [], hasMore: false }))
    finish()
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.deepEqual(states, ['syncing', 'idle'])
    t.mock.timers.tick(0)
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.deepEqual(states, ['syncing', 'idle', 'syncing', 'success'])
  } finally { scheduler.uninstall() }
})

test('adaptive polling stays quiet, accelerates for remote changes and bypasses hints on local writes', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100000 })
  let checks = 0, cycles = 0
  let token: Uint8Array | null = null
  const signal = new SyncSignal({
    get: async key => { assert.equal(key, 'yishankanban-sync/workspaces/w/signal.json'); checks++; return token },
    put: async (_, body) => { token = body }, list: async () => ({ keys: [], nextCursor: null }), delete: async () => {}
  }, 'w', async () => false)
  const scheduler = new BackgroundSync({
    createStore: () => ({ recordRuntimeError: async () => {} } as unknown as LocalSyncStore)
  })
  const step = async (ms: number) => {
    t.mock.timers.tick(ms)
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  try {
    scheduler.install(async () => ({
      changes: ++cycles === 2 ? [{ entityType: 'card', entityId: 'c', operation: 'patch' }] : [], hasMore: false
    }), signal)
    await step(0)
    await step(2999)
    assert.equal(checks, 1)
    await step(1)
    assert.deepEqual([checks, cycles], [2, 1])
    await signal.publish()
    await step(3000)
    assert.equal(cycles, 2)
    await step(1999)
    assert.equal(checks, 3)
    await step(1)
    assert.equal(checks, 4)
    scheduler.nudge()
    await step(299)
    assert.equal(cycles, 2)
    await step(1)
    assert.equal(cycles, 3)
    await step(120000)
    const idle = checks
    await step(4999)
    assert.equal(checks, idle)
    await step(1)
    assert.equal(checks, idle + 1)
    scheduler.noteActivity()
    await step(0)
    assert.equal(checks, idle + 2)
    scheduler.noteBackgroundTransition()
    await step(29999)
    assert.equal(checks, idle + 2)
    await step(1)
    assert.equal(checks, idle + 3)
    scheduler.noteForegroundTransition()
    await step(0)
    assert.equal(cycles, 4)
  } finally { scheduler.uninstall() }
})

test('signal never masks concurrent writes, pending work, lost hints or failed pulls', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  let pending = false
  let token: Uint8Array | null = null
  const signal = new SyncSignal({
    get: async () => token, put: async (_, body) => { token = body },
    list: async () => ({ keys: [], nextCursor: null }), delete: async () => {}
  }, 'w', async () => pending)
  assert.equal(await signal.needsSync(false), true)
  await signal.publish()
  signal.completed()
  assert.equal(await signal.needsSync(true), true)
  assert.equal(await signal.needsSync(true), true)
  signal.completed()
  assert.equal(await signal.needsSync(true), false)
  pending = true
  assert.equal(await signal.needsSync(true), true)
  pending = false
  t.mock.timers.tick(300000)
  assert.equal(await signal.needsSync(true), true)
})

test('turning cloud sync off then on discards a stale failure for the same workspace', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100000 })
  let fail!: (error: Error) => void
  const old = new Promise<never>((_, reject) => { fail = reject })
  const errors: unknown[] = []
  const saved: unknown[] = []
  const scheduler = new BackgroundSync({
    onError: error => errors.push(error),
    createStore: () => ({ recordRuntimeError: async (error: unknown) => { saved.push(error) } } as unknown as LocalSyncStore)
  })
  const flush = async () => {
    t.mock.timers.tick(0)
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  try {
    scheduler.install(() => old)
    await flush()
    scheduler.uninstall()
    scheduler.install(async () => ({ changes: [], hasMore: false }))
    fail(new Error('workspace_not_open'))
    await flush()
    await flush()
    assert.deepEqual(errors, [])
    assert.deepEqual(saved, [null])
    assert.equal(scheduler.currentState(), 'success')
  } finally { scheduler.uninstall() }
})
