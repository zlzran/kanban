import assert from 'node:assert/strict'
import test from 'node:test'
import type { LocalSyncStore } from '../../src/application/ports/SyncTransport'
import { BackgroundSync } from '../../src/main/sync/backgroundSync'
import { SyncSessionExpired, withSyncRecovery } from '../../src/main/sync/sessionRecovery'
import { SyncSignal } from '../../src/main/sync/syncSignal'

test('reopens an expired sync session once, never on conflict or after a workspace change', async () => {
  for (const scenario of ['recover', 'persistent', 'conflict', 'disabled', 'switched']) {
    let tries = 0, checks = 0
    const result = withSyncRecovery(async () => {
      tries++
      if (scenario === 'conflict') throw Error('conflict')
      if (tries === 1 || scenario === 'persistent') throw new SyncSessionExpired()
      return 'done'
    }, async () => {
      checks++
      return scenario !== 'disabled' && scenario !== 'switched'
    })
    if (scenario === 'recover') assert.equal(await result, 'done')
    else await assert.rejects(result, scenario === 'conflict' ? /conflict/ : SyncSessionExpired)
    assert.equal(tries, ['persistent', 'recover'].includes(scenario) ? 2 : 1)
    assert.equal(checks, scenario === 'conflict' ? 0 : 1)
  }
})

const tick = async (t: import('node:test').TestContext, ms: number) => {
  t.mock.timers.tick(ms)
  await new Promise<void>(resolve => setImmediate(resolve))
}
const scheduler = () => new BackgroundSync({
  createStore: () => ({ recordRuntimeError: async () => {} } as unknown as LocalSyncStore)
})

test('ten reconnects, offline edits, sleep and resume preserve pending uploads and stop old timers', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const sync = scheduler()
  const pending: number[] = [], sent: number[] = []
  let calls = 0, online = false
  const run = async () => {
    calls++
    if (!online) throw Error('offline')
    sent.push(...pending.splice(0))
    return { changes: [], hasMore: false }
  }
  try {
    for (let i = 0; i < 10; i++) {
      sync.install(run)
      await tick(t, 0)
      pending.push(i)
      sync.uninstall()
      await tick(t, 60000)
      assert.equal(calls, i + 1)
    }
    sync.install(run)
    await tick(t, 0)
    assert.equal(sync.currentState(), 'failed')
    online = true
    const recovery = sync.requestNow()
    await tick(t, 0)
    await recovery
    assert.equal(sync.currentState(), 'success')
    sync.noteBackgroundTransition()
    t.mock.timers.setTime(Date.now() + 3600000)
    sync.noteSystemResume()
    sync.noteSystemResume()
    await tick(t, 0)
    assert.equal(calls, 13)
    assert.deepEqual(sent, Array.from({ length: 10 }, (_, i) => i))
    assert.equal(pending.length, 0)
  } finally { sync.uninstall() }
})

test('24 virtual hours of quiet polling find lost hints and stay within the five-minute sweep budget', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const sync = scheduler()
  let reads = 0, cycles = 0, maxGap = 0, last = Date.now()
  const signal = new SyncSignal({
    get: async () => { reads++; return null },
    put: async () => { throw Error('lost hint') },
    list: async () => ({ keys: [], nextCursor: null }), delete: async () => {}
  }, 'fixture', async () => false)
  try {
    sync.install(async () => {
      cycles++
      maxGap = Math.max(maxGap, Date.now() - last)
      last = Date.now()
      return { changes: [], hasMore: false }
    }, signal)
    await tick(t, 0)
    await signal.publish()
    for (let i = 0; i < 40; i++) await tick(t, 3000)
    for (let elapsed = 120; elapsed < 86400; elapsed += 5) await tick(t, 5000)
    assert.equal(reads, 1 + 40 + (86400 - 120) / 5)
    assert.equal(cycles, 1 + 86400 / 300)
    assert.equal(maxGap, 300000)
    assert.equal(sync.currentState(), 'success')
  } finally { sync.uninstall() }
})

test('notification bursts wake once and never restart a detached provider', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const sync = scheduler()
  let turns = 0
  try {
    sync.install(async () => { turns++; return { changes: [], hasMore: false } })
    await tick(t, 0)
    sync.wake('localEdit')
    await tick(t, 100)
    assert.equal(turns, 1)
    for (let i = 0; i < 10; i++) sync.wake('remoteNotification')
    await tick(t, 0)
    assert.equal(turns, 2)
    sync.uninstall()
    sync.wake('remoteNotification')
    await tick(t, 10000)
    assert.equal(turns, 2)
  } finally { sync.uninstall() }
})
