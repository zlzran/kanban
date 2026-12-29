// Wall-clock companion to the virtual 24h regression. Both synthetic peers
// use the production Mac scheduler and object transport; no S3 credentials.
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const { BackgroundSync } = require('../.contract-test-dist/src/main/sync/backgroundSync')
const { SyncSignal } = require('../.contract-test-dist/src/main/sync/syncSignal')
const { ObjectStoreSyncTransport } = require('../.contract-test-dist/src/main/sync/objectStoreSyncTransport')
const minutes = Number(process.argv[2])
assert.ok(Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440)
const objects = new Map()
const store = {
  async list(prefix) { return { keys: [...objects.keys()].filter(k => k.startsWith(prefix)), nextCursor: null } },
  async get(key) { return objects.get(key) ?? null },
  async put(key, bytes, options) {
    if (options?.ifNoneMatch) assert.ok(!objects.has(key))
    objects.set(key, bytes)
  }
}
let failure
function peer(id) {
  const outbox = new Map(), received = new Set()
  let cursor = null
  const local = {
    identity: async () => ({ workspaceId: 'soak', replicaId: id }),
    pending: async () => [...outbox.values()],
    acknowledge: async key => assert.ok(outbox.delete(key)),
    cursor: async () => cursor,
    stageRemoteBatch: async batch => {
      for (const item of batch.changes) {
        assert.ok(!received.has(item.changeId), 'duplicate delivery')
        received.add(item.changeId)
      }
      cursor = batch.nextCursor
    },
    applyStaged: async () => ({ changes: [], remaining: false, applied: 0, conflicts: 0 }),
    recordRuntimeError: async () => {}
  }
  const signal = new SyncSignal(store, 'soak', async () => !!outbox.size)
  const sync = new BackgroundSync({ createStore: () => local, onError: e => { failure = e } })
  sync.install(new ObjectStoreSyncTransport(store, id, () => signal.publish()), signal)
  return { sync, outbox, received, edit(i) {
    const key = id + '-' + i
    outbox.set(key, { operationId: key, entityType: 'card', entityId: key, operation: 'upsert',
      payload: { title: key }, baseRevision: 0, entityVersion: 1, deviceId: id, retryCount: 0 })
    sync.nudge()
  } }
}
async function run() {
  const a = peer('a'), b = peer('b')
  const start = performance.now()
  try {
    for (let i = 1; i <= minutes; i++) {
      const before = performance.now()
      a.edit(i)
      b.edit(i)
      while (a.outbox.size || b.outbox.size || !a.received.has('b-' + i) || !b.received.has('a-' + i)) {
        if (failure) throw failure
        assert.ok(performance.now() - before < 15000, 'sync stalled at minute ' + i)
        await delay(100)
      }
      console.log(JSON.stringify({ minute: i, elapsedMs: performance.now() - before, rss: process.memoryUsage().rss }))
      await delay(Math.max(0, start + i * 60000 - performance.now()))
    }
    if (failure) throw failure
    assert.equal(a.received.size, minutes)
    assert.equal(b.received.size, minutes)
  } finally { a.sync.uninstall(); b.sync.uninstall() }
}
run().catch(e => { console.error(e); process.exitCode = 1 })
